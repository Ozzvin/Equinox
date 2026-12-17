// Package api exposes the core over HTTP/JSON. Every request needs the API token, so a
// web page opened in the user's browser cannot drive the client through localhost.
package api

import (
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/anacrolix/torrent/metainfo"

	equinox "github.com/Ozzvin/equinox"
	"github.com/Ozzvin/equinox/internal/buildinfo"
	"github.com/Ozzvin/equinox/internal/changelog"
	"github.com/Ozzvin/equinox/internal/config"
	"github.com/Ozzvin/equinox/internal/core"
)

const maxTorrentFile = 8 << 20

// OpenToken is the key of a server in open mode (see SetOpen). It is no secret: the pages carry it so that they
// send the Authorization header every request needs, which a page of another site cannot do without a
// preflight request that this server never allows.
const OpenToken = "open"

// Server is the HTTP handler.
type Server struct {
	m     *core.Manager
	cfg   *config.Store
	token string
	ui    http.Handler
	mux   *http.ServeMux

	open       bool     // a proxy in front does the signing in: no personal key, more host names
	extraHosts []string // host names allowed in open mode besides the usual ones
	fixedPort  int      // the torrent port given at start (-torrent-port), 0 = the setting rules
	places     []Place  // the folders a container is given, by the names its system shows (-place); none = the whole disk
	desktop    Desktop  // the desktop program whose window is the user's own browser (Linux), see SetBrowserApp
}

// SetOpen puts the server in open mode, for running behind a proxy that signs the user in (Umbrel's app proxy
// does): nobody has to carry a personal key, every page gets OpenToken, and the host names of the requests
// need not be loopback ones. Because DNS rebinding needs a name, a request is still refused unless it comes
// by an IP address, a short or local name (see hostAllowed) or one of extraHosts.
func (s *Server) SetOpen(extraHosts []string) {
	s.open = true
	s.token = OpenToken
	s.extraHosts = extraHosts
}

// SetPlaces gives the folders the server may use, by the names the system around it shows them under (Umbrel's
// Files: "Downloads" is /downloads in the container). The page then shows paths by those names, and the folder
// picker offers just these folders and does not go above them.
func (s *Server) SetPlaces(ps []Place) { s.places = ps }

// SetFixedPort says the torrent port was given at start and is not the page's to change: a container publishes just
// that port, and a different one would get no incoming connections at all (found on Umbrel, where the button for a
// random port moved the program off the published one).
func (s *Server) SetFixedPort(port int) { s.fixedPort = port }

// LoadToken returns the persistent API token stored at path, creating it if needed.
func LoadToken(path string) (string, error) {
	if b, err := os.ReadFile(path); err == nil && len(strings.TrimSpace(string(b))) >= 32 {
		return strings.TrimSpace(string(b)), nil
	}
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	tok := hex.EncodeToString(raw)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	return tok, os.WriteFile(path, []byte(tok), 0o600)
}

// New builds the handler. ui serves the web interface for non-API paths (may be nil).
func New(m *core.Manager, cfg *config.Store, token string, ui http.Handler) *Server {
	s := &Server{m: m, cfg: cfg, token: token, ui: ui, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Reject DNS-rebinding: only loopback host names are accepted (more in open mode).
	if !s.hostAllowed(r.Host) {
		http.Error(w, "forbidden host", http.StatusForbidden)
		return
	}
	if r.URL.Path == "/session.js" {
		// The page loads this before its own script: it hands over the key of an open server. Elsewhere it is empty.
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if s.open {
			_, _ = w.Write([]byte("window.__equinoxToken = \"" + OpenToken + "\";\n"))
			// on another machine (Umbrel): the page offers nothing that opens a file manager there
			_, _ = w.Write([]byte("window.__equinoxRemote = true;\n"))
		}
		if s.desktop != nil {
			_, _ = w.Write([]byte("window.__equinoxBrowserApp = true;\n"))
		}
		if len(s.places) > 0 { // before the page's first request: it shows every path by these names
			b, _ := json.Marshal(s.places)
			_, _ = w.Write([]byte("window.__equinoxPlaces = " + string(b) + ";\n"))
		}
		return
	}
	// The UI files hold no secrets; the page itself supplies the token to /api calls.
	if s.ui != nil && !strings.HasPrefix(r.URL.Path, "/api/") {
		s.ui.ServeHTTP(w, r)
		return
	}
	if !s.authorised(r) {
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	s.mux.ServeHTTP(w, r)
}

func hostName(h string) string {
	if i := strings.LastIndexByte(h, ':'); i >= 0 && !strings.HasSuffix(h, "]") {
		h = h[:i]
	}
	return strings.ToLower(strings.Trim(h, "[]"))
}

func loopbackHost(h string) bool {
	h = hostName(h)
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

// localSuffixes end the names of hosts on a home network, an onion service or a tailnet.
var localSuffixes = []string{".local", ".lan", ".home.arpa", ".onion", ".ts.net"}

// hostAllowed decides by the Host header. Normally only loopback names pass. In open mode also an IP address
// (it cannot be rebound), a name of one label (a container or a machine in the network), a name under
// localSuffixes and the names given with SetOpen.
func (s *Server) hostAllowed(host string) bool {
	if loopbackHost(host) {
		return true
	}
	if !s.open {
		return false
	}
	h := hostName(host)
	if net.ParseIP(h) != nil || (h != "" && !strings.Contains(h, ".")) {
		return true
	}
	for _, suf := range localSuffixes {
		if strings.HasSuffix(h, suf) {
			return true
		}
	}
	for _, x := range s.extraHosts {
		if strings.EqualFold(strings.TrimSpace(x), h) {
			return true
		}
	}
	return false
}

// authorised accepts "Authorization: Bearer <token>"; players that cannot set headers
// may use ?token= on the stream URL.
func (s *Server) authorised(r *http.Request) bool {
	got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if got == "" && (strings.HasSuffix(r.URL.Path, "/stream") || r.URL.Path == "/api/tracker-icon") { // an <img> cannot set headers either
		got = r.URL.Query().Get("token")
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) == 1
}

func (s *Server) routes() {
	s.desktopRoutes()
	s.mux.HandleFunc("GET /api/torrents", s.list)
	s.mux.HandleFunc("POST /api/torrents", s.add)
	s.mux.HandleFunc("DELETE /api/torrents/{hash}", s.remove)
	s.mux.HandleFunc("POST /api/torrents/{hash}/pause", s.pause(true))
	s.mux.HandleFunc("POST /api/torrents/{hash}/resume", s.pause(false))
	s.mux.HandleFunc("POST /api/torrents/{hash}/sequential", s.sequential)
	s.mux.HandleFunc("POST /api/torrents/{hash}/ratio-limit", s.ratioLimit)
	s.mux.HandleFunc("POST /api/torrents/{hash}/seed-time-limit", s.seedTimeLimit)
	s.mux.HandleFunc("POST /api/torrents/{hash}/queue", s.queueMove)
	s.mux.HandleFunc("POST /api/torrents/{hash}/label", s.label)
	s.mux.HandleFunc("POST /api/torrents/{hash}/move", s.moveStorage)
	s.mux.HandleFunc("GET /api/torrents/{hash}/details", s.details)
	s.mux.HandleFunc("GET /api/torrents/{hash}/peers", s.peers)
	s.mux.HandleFunc("POST /api/torrents/{hash}/trackers", s.addTracker)
	s.mux.HandleFunc("POST /api/torrents/{hash}/peers", s.addPeers)
	s.mux.HandleFunc("GET /api/torrents/{hash}/manual-peers", s.manualPeers)
	s.mux.HandleFunc("POST /api/torrents/{hash}/manual-peers/remove", s.removeManualPeers)
	s.mux.HandleFunc("POST /api/torrents/{hash}/recheck", s.recheck)
	s.mux.HandleFunc("POST /api/torrents/{hash}/max-connections", s.maxConns)
	s.mux.HandleFunc("GET /api/torrents/{hash}/status", s.statusExtra)
	s.mux.HandleFunc("POST /api/torrents/{hash}/edge-pieces", s.edgePieces)
	s.mux.HandleFunc("POST /api/torrents/{hash}/move-done", s.moveDone)
	s.mux.HandleFunc("GET /api/restart-required", s.restartRequired)
	s.mux.HandleFunc("GET /api/torrents/{hash}/files", s.files)
	s.mux.HandleFunc("POST /api/torrents/{hash}/files/priority", s.filePriority)
	s.mux.HandleFunc("GET /api/torrents/{hash}/files/{idx}/stream", s.stream)
	s.mux.HandleFunc("POST /api/torrents/{hash}/open-folder", s.openFolder)
	s.mux.HandleFunc("POST /api/torrents/{hash}/files/{idx}/open", s.openFile)
	s.mux.HandleFunc("POST /api/torrents/{hash}/files/delete", s.deleteFiles)
	s.mux.HandleFunc("GET /api/fs", s.fsList)
	s.mux.HandleFunc("POST /api/fs/mkdir", s.fsMkdir)
	s.mux.HandleFunc("POST /api/stage", s.stage)
	s.mux.HandleFunc("POST /api/stage-url", s.stageURL)
	s.mux.HandleFunc("POST /api/stage-path", s.stagePath)
	s.mux.HandleFunc("GET /api/changelog", s.changelog)
	s.mux.HandleFunc("GET /api/tracker-icon", s.trackerIcon)
	s.mux.HandleFunc("GET /api/stage/{id}", s.stagedInfo)
	s.mux.HandleFunc("DELETE /api/stage/{id}", s.unstage)
	s.mux.HandleFunc("GET /api/pending-add", s.pendingAdd)
	s.mux.HandleFunc("POST /api/pending-add", s.postPendingAdd)
	s.mux.HandleFunc("POST /api/add-batch", s.addBatch)
	s.mux.HandleFunc("GET /api/add-dialog", s.addDialog)
	s.mux.HandleFunc("PUT /api/add-defaults", s.putAddDefaults)
	s.mux.HandleFunc("POST /api/create", s.createTorrent)
	s.mux.HandleFunc("GET /api/create/{id}", s.createStatus)
	s.mux.HandleFunc("GET /api/settings", s.getSettings)
	s.mux.HandleFunc("GET /api/settings/defaults", s.getSettingsDefaults)
	s.mux.HandleFunc("GET /api/about", s.about)
	s.mux.HandleFunc("GET /api/update", s.updateCheck)
	s.mux.HandleFunc("GET /api/update-progress", s.updateProgress)
	s.mux.HandleFunc("PUT /api/settings", s.putSettings)
	s.mux.HandleFunc("POST /api/altspeed", s.altSpeed)
	s.mux.HandleFunc("POST /api/pause-all", s.pauseAll)
	s.mux.HandleFunc("GET /api/port", s.port)
	s.mux.HandleFunc("POST /api/port/refresh", s.portRefresh)
	s.mux.HandleFunc("POST /api/port/mapping", s.portMapping)
	s.mux.HandleFunc("GET /api/stats", s.stats)
}

// ---------------------------------------------------------------- helpers

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	code := http.StatusInternalServerError
	switch {
	case errors.Is(err, core.ErrNotFound):
		code = http.StatusNotFound
	case errors.Is(err, core.ErrInvalidInput):
		code = http.StatusBadRequest
	case errors.Is(err, core.ErrNoDiskSpace):
		code = http.StatusInsufficientStorage
	case errors.Is(err, core.ErrNoMetadata), errors.Is(err, core.ErrBusy):
		code = http.StatusConflict
	}
	writeJSON(w, code, bodyOf(err))
}

// errorBody is how an error goes to the page: its text, and the code and the blanks of the text for a client that
// words it itself (see core.Coder).
type errorBody struct {
	Error string   `json:"error"`
	Code  string   `json:"code,omitempty"`
	Args  []string `json:"args,omitempty"`
}

func bodyOf(err error) errorBody {
	body := errorBody{Error: err.Error()}
	var coded core.Coder
	if errors.As(err, &coded) {
		body.Code, body.Args = coded.ErrCode()
		if body.Code == "" {
			body.Args = nil
		}
	}
	return body
}

func decode(r *http.Request, v any) error {
	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(v)
}

// ---------------------------------------------------------------- torrents

func (s *Server) list(w http.ResponseWriter, r *http.Request) {
	list := s.m.List()
	s.colorLabels(list)
	writeJSON(w, http.StatusOK, list)
}

// add accepts either multipart form field "file" (.torrent) or JSON {"magnet": "..."}.
// With ?paused=1 the torrent is added stopped, so files can be chosen before it starts;
// ?save_path=<folder> picks the download folder and ?label=<name> sets the category (whose
// configured folder is used when no save_path is given).
func (s *Server) add(w http.ResponseWriter, r *http.Request) {
	var hash string
	var err error
	var opts []core.AddOption
	q := r.URL.Query()
	if q.Get("paused") == "1" {
		opts = append(opts, core.WithPaused())
	}
	if p := q.Get("save_path"); p != "" {
		opts = append(opts, core.WithSavePath(p))
	}
	if l := q.Get("label"); l != "" {
		opts = append(opts, core.WithLabel(l))
	}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
		r.Body = http.MaxBytesReader(w, r.Body, maxTorrentFile)
		f, _, ferr := r.FormFile("file")
		if ferr != nil {
			fail(w, errors.Join(core.ErrInvalidInput, ferr))
			return
		}
		defer f.Close()
		raw, rerr := io.ReadAll(f)
		if rerr != nil {
			fail(w, errors.Join(core.ErrInvalidInput, rerr))
			return
		}
		mi, merr := metainfo.Load(bytes.NewReader(raw))
		if merr != nil {
			fail(w, errors.Join(core.ErrInvalidInput, merr))
			return
		}
		hash, err = s.m.AddMetaInfo(mi, append(opts, core.WithRawFile(raw))...)
	} else {
		var body struct {
			Magnet string `json:"magnet"`
		}
		if derr := decode(r, &body); derr != nil || !strings.HasPrefix(body.Magnet, "magnet:") {
			fail(w, core.ErrInvalidInput)
			return
		}
		hash, err = s.m.AddMagnet(body.Magnet, opts...)
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"hash": hash})
}

// remove deletes a torrent; ?data=1 also deletes files and the saved .torrent copy.
func (s *Server) remove(w http.ResponseWriter, r *http.Request) {
	withData := r.URL.Query().Get("data") == "1"
	if err := s.m.Remove(r.PathValue("hash"), withData); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) pause(p bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := s.m.SetPaused(r.PathValue("hash"), p); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// pauseAll pauses or resumes every torrent: {"paused": true|false}.
func (s *Server) pauseAll(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Paused bool `json:"paused"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"changed": s.m.SetAllPaused(b.Paused)})
}

func (s *Server) sequential(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetSequential(r.PathValue("hash"), b.Enabled); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) ratioLimit(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Limit float64 `json:"limit"`
	}
	if err := decode(r, &b); err != nil || b.Limit < 0 {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetRatioLimit(r.PathValue("hash"), b.Limit); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) seedTimeLimit(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Minutes int `json:"minutes"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetSeedTimeLimit(r.PathValue("hash"), b.Minutes); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) details(w http.ResponseWriter, r *http.Request) {
	d, err := s.m.Details(r.PathValue("hash"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (s *Server) peers(w http.ResponseWriter, r *http.Request) {
	p, err := s.m.Peers(r.PathValue("hash"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// addTracker adds an announce URL: {"url": "udp://tracker.example:6969/announce"}.
func (s *Server) addTracker(w http.ResponseWriter, r *http.Request) {
	var b struct {
		URL string `json:"url"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.AddTracker(r.PathValue("hash"), b.URL); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// addPeers gives a torrent peers to try: {"peers": ["203.0.113.5:51413", "[2001:db8::1]:6881", "seedbox.lan:6881"]}. The
// answer tells how many were new and which could not be used.
func (s *Server) addPeers(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Peers []string `json:"peers"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	res, err := s.m.AddPeers(r.PathValue("hash"), b.Peers)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// manualPeers lists the peers the user added by hand: each with whether it is connected and whether it has been
// silent so long that removing it is worth suggesting.
func (s *Server) manualPeers(w http.ResponseWriter, r *http.Request) {
	list, err := s.m.ManualPeers(r.PathValue("hash"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// removeManualPeers forgets peers added by hand and drops their connections: {"addrs": ["203.0.113.5:6881"]}.
func (s *Server) removeManualPeers(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Addrs []string `json:"addrs"`
	}
	if err := decode(r, &b); err != nil || len(b.Addrs) == 0 {
		fail(w, core.ErrInvalidInput)
		return
	}
	n, err := s.m.RemoveManualPeers(r.PathValue("hash"), b.Addrs)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"removed": n})
}

// maxConns limits the peer connections of one torrent: {"limit": 20} (0 = global setting).
func (s *Server) maxConns(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Limit int `json:"limit"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetTorrentMaxConns(r.PathValue("hash"), b.Limit); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// restartRequired reports whether saved settings need a restart to take effect.
func (s *Server) restartRequired(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.m.RestartInfo())
}

// noFileManager refuses "show in the file manager" for a server behind a proxy (Umbrel): it runs in a container on
// another machine, where no one would see a file manager open; the page does not offer it there either.
func (s *Server) noFileManager(w http.ResponseWriter) bool {
	if !s.open {
		return false
	}
	fail(w, &core.CodedError{Code: "fs.no_file_manager", Msg: "на этом сервере нельзя открыть папку: он работает на другом устройстве", Err: core.ErrInvalidInput})
	return true
}

// openFolder shows the torrent's files in the system file manager (this machine only).
func (s *Server) openFolder(w http.ResponseWriter, r *http.Request) {
	if s.noFileManager(w) {
		return
	}
	if err := s.m.OpenFolder(r.PathValue("hash")); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// openFile shows one file of a torrent in the file manager.
func (s *Server) openFile(w http.ResponseWriter, r *http.Request) {
	if s.noFileManager(w) {
		return
	}
	idx, err := strconv.Atoi(r.PathValue("idx"))
	if err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.OpenFile(r.PathValue("hash"), idx); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// deleteFiles takes files out of a torrent and deletes them from the disk: POST {"files": [0, 3]}.
func (s *Server) deleteFiles(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Files []int `json:"files"`
	}
	if err := decode(r, &b); err != nil || len(b.Files) == 0 {
		fail(w, core.ErrInvalidInput)
		return
	}
	n, err := s.m.DeleteFiles(r.PathValue("hash"), b.Files)
	if err != nil {
		if n > 0 { // some were deleted before the failure: say so
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error(), "deleted": n})
			return
		}
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"deleted": n})
}

// stage parses an uploaded .torrent for the "Add torrents" list: multipart field "file".
func (s *Server) stage(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxTorrentFile)
	f, _, err := r.FormFile("file")
	if err != nil {
		fail(w, errors.Join(core.ErrInvalidInput, err))
		return
	}
	defer f.Close()
	raw, err := io.ReadAll(f)
	if err != nil {
		fail(w, errors.Join(core.ErrInvalidInput, err))
		return
	}
	mi, err := metainfo.Load(bytes.NewReader(raw))
	if err != nil {
		fail(w, errors.Join(core.ErrInvalidInput, err))
		return
	}
	st, err := s.m.Stage(mi, raw)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, st)
}

// trackerIcon is the icon of a tracker's site, ?site=rutracker.org: an image, or 404 when the site has none (or icons are off).
func (s *Server) trackerIcon(w http.ResponseWriter, r *http.Request) {
	data, ctype, err := s.m.TrackerIcon(r.Context(), r.URL.Query().Get("site"))
	if err != nil {
		maxAge := "private, max-age=3600" // a confirmed absence: the page is not to ask again soon
		if errors.Is(err, core.ErrIconPending) {
			maxAge = "private, max-age=3" // a fetch may just now be in flight; retry soon
		}
		w.Header().Set("Cache-Control", maxAge)
		fail(w, err)
		return
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = w.Write(data)
}

// changelog is what each version changed, from the CHANGELOG.md the program carries: the newest first, only the lines
// that concern this platform. "current" is the entry of this build ("1.1.0" for 1.1.0-rc17).
func (s *Server) changelog(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"current":  changelog.Base(buildinfo.Version),
		"releases": changelog.For(changelog.Parse(equinox.Changelog), buildinfo.Platform()),
	})
}

// stageURL downloads the .torrent a link leads to and puts it on the list like a file that was uploaded:
// {"url": "https://…/file.torrent"}.
func (s *Server) stageURL(w http.ResponseWriter, r *http.Request) {
	var b struct {
		URL string `json:"url"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	raw, err := core.FetchTorrent(r.Context(), b.URL)
	if err != nil {
		fail(w, err)
		return
	}
	mi, err := metainfo.Load(bytes.NewReader(raw))
	if err != nil {
		fail(w, &core.CodedError{Code: "url.not_torrent", Msg: "по ссылке лежит не файл .torrent", Err: core.ErrInvalidInput})
		return
	}
	st, err := s.m.Stage(mi, raw)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, st)
}

func (s *Server) unstage(w http.ResponseWriter, r *http.Request) {
	s.m.Unstage(r.PathValue("id"))
	w.WriteHeader(http.StatusNoContent)
}

// stagedInfo describes a staged torrent again, for a client that only has its id (used after
// pendingAdd names it).
func (s *Server) stagedInfo(w http.ResponseWriter, r *http.Request) {
	st, ok := s.m.StagedInfo(r.PathValue("id"))
	if !ok {
		fail(w, core.ErrNotFound)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

// pendingAdd returns and clears the magnets/staged files queued by a second launch or the desktop
// app opening a file from outside (see postPendingAdd); the page polls this to open the "Add
// torrents" dialog with them instead of adding them silently. The window made for adding (?for=window)
// gets everything at once; the main window only what has been waiting for core.PendingGrace.
func (s *Server) pendingAdd(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.m.TakePendingAdds(r.URL.Query().Get("for") == "window"))
}

// postPendingAdd queues one magnet link for pendingAdd: POST {"magnet": "..."}. A .torrent file
// goes through POST /api/stage first, then its id is queued the same way.
func (s *Server) postPendingAdd(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Magnet string `json:"magnet"`
		Stage  string `json:"stage"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	switch {
	case b.Magnet != "":
		s.m.QueueExternalAdd(core.PendingAdd{Kind: "magnet", Magnet: b.Magnet})
	case b.Stage != "":
		if _, ok := s.m.StagedInfo(b.Stage); !ok {
			fail(w, core.ErrInvalidInput)
			return
		}
		s.m.QueueExternalAdd(core.PendingAdd{Kind: "stage", Stage: b.Stage})
	default:
		fail(w, core.ErrInvalidInput)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// addBatch adds a whole list, each entry with its own options:
// {"items": [{"stage": "id" | "magnet": "..." | "infohash": "...", "options": {...}}]}.
func (s *Server) addBatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Items []core.BatchItem `json:"items"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	res, err := s.m.AddBatch(body.Items)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": res})
}

// addDialog returns what the "Add torrents" dialog starts with.
func (s *Server) addDialog(w http.ResponseWriter, r *http.Request) {
	list := s.m.List()
	s.colorLabels(list)
	info := s.m.AddDialog()
	// This response is also used by the standalone add window, which never
	// loads the main torrent list or settings. Copy the configured paths before
	// including labels that only exist on torrents; do not mutate settings.
	labels := make(map[string]string, len(info.Labels))
	for label, path := range info.Labels {
		labels[label] = path
	}
	for _, t := range list {
		if _, ok := labels[t.Label]; t.Label != "" && !ok {
			labels[t.Label] = ""
		}
	}
	info.Labels = labels
	writeJSON(w, http.StatusOK, struct {
		core.AddDialogInfo
		LabelColors map[string]string `json:"labelColors"`
	}{info, s.cfg.Get().LabelColors})
}

func (s *Server) putAddDefaults(w http.ResponseWriter, r *http.Request) {
	var d config.AddDefaults
	if err := decode(r, &d); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetAddDefaults(d); err != nil {
		fail(w, err)
		return
	}
	s.addDialog(w, r)
}

// createTorrent starts making a .torrent from local data (202 with the job); follow it with
// GET /api/create/{id}.
func (s *Server) createTorrent(w http.ResponseWriter, r *http.Request) {
	var req core.CreateRequest
	if err := decode(r, &req); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	job, err := s.m.StartCreate(req)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, job)
}

func (s *Server) createStatus(w http.ResponseWriter, r *http.Request) {
	job, err := s.m.Create(r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, job)
}

// recheck re-hashes the torrent's data in the background (202); see the "checking" field. With {"files": [1, 4]}
// only those files are checked (the pieces they lie in); no body or no files: the whole torrent.
func (s *Server) recheck(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Files []int `json:"files"`
	}
	if err := decode(r, &b); err != nil && !errors.Is(err, io.EOF) {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.RecheckFiles(r.PathValue("hash"), b.Files); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

// moveStorage moves a torrent's files to another folder: {"path": "D:\\Media"}. It answers
// 202 at once; the progress shows in the torrent's "moving" field.
func (s *Server) moveStorage(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Path string `json:"path"`
	}
	if err := decode(r, &b); err != nil || b.Path == "" {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.MoveStorage(r.PathValue("hash"), b.Path); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusAccepted)
}

// label sets the category of a torrent: {"label": "Фильмы"} ("" clears it).
func (s *Server) label(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Label string `json:"label"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetLabel(r.PathValue("hash"), b.Label); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// queueMove changes the queue position: {"move": "top|up|down|bottom"}.
func (s *Server) queueMove(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Move string `json:"move"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.MoveInQueue(r.PathValue("hash"), b.Move); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) files(w http.ResponseWriter, r *http.Request) {
	fs, err := s.m.Files(r.PathValue("hash"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, fs)
}

// filePriority sets the priority of files: {"files": [0, 2], "priority": "skip|normal|high"}.
func (s *Server) filePriority(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Files    []int  `json:"files"`
		Priority string `json:"priority"`
	}
	if err := decode(r, &b); err != nil || len(b.Files) == 0 {
		fail(w, core.ErrInvalidInput)
		return
	}
	prio, err := core.ParsePriority(b.Priority)
	if err != nil {
		fail(w, err)
		return
	}
	if err := s.m.SetFilePriorities(r.PathValue("hash"), b.Files, prio); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// stream serves a file with Range support so players can seek during the download.
func (s *Server) stream(w http.ResponseWriter, r *http.Request) {
	idx, err := strconv.Atoi(r.PathValue("idx"))
	if err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	st, err := s.m.OpenStream(r.PathValue("hash"), idx)
	if err != nil {
		fail(w, err)
		return
	}
	defer st.Close()
	st.SetContext(r.Context()) // a player gone (a seek drops the old request) stops waiting for a piece nobody has
	// A file of the torrent is served from the program's own address, with the key in the link: an .html or .svg
	// (or a "film" with a page inside, where the system knows no video types) must not run there as a page. Its type
	// comes from our list, not from the system or a look at the content, and the browser keeps it in a sandbox.
	h := w.Header()
	h.Set("Content-Type", mediaType(st.Name))
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "sandbox")
	http.ServeContent(w, r, st.Name, time.Time{}, st)
}

// mediaTypes are the types a player link is served with; anything else goes as application/octet-stream.
var mediaTypes = map[string]string{
	".mp4": "video/mp4", ".m4v": "video/mp4", ".mkv": "video/x-matroska", ".webm": "video/webm",
	".avi": "video/x-msvideo", ".mov": "video/quicktime", ".wmv": "video/x-ms-wmv", ".flv": "video/x-flv",
	".mpg": "video/mpeg", ".mpeg": "video/mpeg", ".ts": "video/mp2t", ".m2ts": "video/mp2t", ".mts": "video/mp2t",
	".ogv": "video/ogg", ".3gp": "video/3gpp",
	".mp3": "audio/mpeg", ".flac": "audio/flac", ".m4a": "audio/mp4", ".m4b": "audio/mp4", ".aac": "audio/aac",
	".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav", ".wma": "audio/x-ms-wma",
	".srt": "application/x-subrip", ".vtt": "text/vtt", ".ass": "text/x-ssa", ".ssa": "text/x-ssa",
}

func mediaType(name string) string {
	if t, ok := mediaTypes[strings.ToLower(filepath.Ext(name))]; ok {
		return t
	}
	return "application/octet-stream"
}

// ---------------------------------------------------------------- settings & status

func (s *Server) getSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.settingsView())
}

// settingsView is the settings as the page gets them, with what the page must know besides.
func (s *Server) settingsView() any {
	return struct {
		config.Settings
		PortFixed bool `json:"portFixed,omitempty"` // the port was given at start: the page shows it but does not change it
	}{s.cfg.Get(), s.fixedPort > 0}
}

// getSettingsDefaults gives the settings as a fresh install has them, for "reset the section to the defaults" in
// the settings dialog. The data folder is the current one: its default depends on the machine, so a reset keeps it.
func (s *Server) getSettingsDefaults(w http.ResponseWriter, r *http.Request) {
	d := config.Default("")
	d.DataDir = s.cfg.Get().DataDir
	writeJSON(w, http.StatusOK, d)
}

// putSettings changes the settings; most take effect at once.
//
// Every field is optional: one left out keeps what it is, so a window that shows only some settings sends only those
// and cannot undo what another window changed meanwhile. All of the request is checked before anything is changed.
func (s *Server) putSettings(w http.ResponseWriter, r *http.Request) {
	var b struct {
		DownLimitKBps    *int                `json:"downLimitKBps"`
		UpLimitKBps      *int                `json:"upLimitKBps"`
		AltDownLimitKBps *int                `json:"altDownLimitKBps"`
		AltUpLimitKBps   *int                `json:"altUpLimitKBps"`
		RatioLimit       *float64            `json:"ratioLimit"`
		SeedTimeLimit    *int                `json:"seedTimeLimitMinutes"` // optional: omitted = unchanged
		NotifyOnComplete *bool               `json:"notifyOnComplete"`     // optional
		AutoUpdateCheck  *bool               `json:"autoUpdateCheck"`      // optional
		TrackerIcons     *bool               `json:"trackerIcons"`         // optional
		StartHidden      *bool               `json:"startHidden"`          // optional
		SetupDone        *bool               `json:"setupDone"`            // optional
		CloseToTray      *bool               `json:"closeToTray"`          // optional
		MinimizeToTray   *bool               `json:"minimizeToTray"`       // optional
		RememberWindow   *bool               `json:"rememberWindow"`       // optional
		MaxChecks        *int                `json:"maxConcurrentChecks"`  // optional
		MaxMoves         *int                `json:"maxConcurrentMoves"`   // optional
		AddPaused        *bool               `json:"addPaused"`            // optional
		AddSequential    *bool               `json:"addSequential"`        // optional: default for new torrents
		AddEdgePieces    *bool               `json:"addEdgePieces"`        // optional: default for new torrents
		SpeedUnit        *string             `json:"speedUnit"`            // optional: bytes | bits
		LimitUnits       *map[string]string  `json:"limitUnits"`           // optional: omitted = unchanged
		Language         *string             `json:"language"`             // optional: "" (as in the system) | ru | en
		MaxActive        *int                `json:"maxActiveDownloads"`
		MaxSeeds         *int                `json:"maxActiveSeeds"` // optional: omitted = unchanged
		AltSchedule      *config.AltSchedule `json:"altSchedule"`    // optional: omitted = unchanged
		// Folders and port: all optional, omitted = unchanged.
		DataDir          *string                  `json:"dataDir"`
		TorrentCopyDir   *string                  `json:"torrentCopyDir"`
		LabelPaths       *map[string]string       `json:"labelPaths"`
		LabelColors      *map[string]string       `json:"labelColors"` // optional: omitted = unchanged
		MoveCompleted    *string                  `json:"moveCompletedDir"`
		WatchDir         *string                  `json:"watchDir"`
		ListenPort       *int                     `json:"listenPort"`
		RouterAddress    *string                  `json:"routerAddress"`
		Network          *config.Network          `json:"network"`
		Preallocate      *bool                    `json:"preallocate"`
		CopyRemovePolicy *config.CopyRemovePolicy `json:"copyRemovePolicy"`
	}
	negative := func(v *int) bool { return v != nil && *v < 0 }
	if err := decode(r, &b); err != nil || negative(b.DownLimitKBps) || negative(b.UpLimitKBps) ||
		negative(b.AltDownLimitKBps) || negative(b.AltUpLimitKBps) || (b.RatioLimit != nil && *b.RatioLimit < 0) || negative(b.MaxActive) ||
		(b.SeedTimeLimit != nil && (*b.SeedTimeLimit < 0 || *b.SeedTimeLimit > 60*24*3650)) ||
		(b.MaxChecks != nil && (*b.MaxChecks < 0 || *b.MaxChecks > 64)) ||
		(b.MaxMoves != nil && (*b.MaxMoves < 0 || *b.MaxMoves > 64)) ||
		(b.MaxSeeds != nil && (*b.MaxSeeds < 0 || *b.MaxSeeds > 100000)) ||
		(b.SpeedUnit != nil && *b.SpeedUnit != "bytes" && *b.SpeedUnit != "bits") ||
		(b.Language != nil && *b.Language != "" && *b.Language != "ru" && *b.Language != "en") {
		fail(w, core.ErrInvalidInput)
		return
	}
	if b.CopyRemovePolicy != nil {
		switch *b.CopyRemovePolicy {
		case config.CopyRemoveWithData, config.CopyRemoveAlways, config.CopyRemoveNever:
		default:
			fail(w, core.ErrInvalidInput)
			return
		}
	}
	var limitUnits map[string]string
	if b.LimitUnits != nil {
		limitUnits = map[string]string{}
		for key, id := range *b.LimitUnits {
			if !config.ValidLimitKey(key) || (id != "" && !config.ValidLimitUnit(id)) {
				fail(w, core.ErrInvalidInput)
				return
			}
			if id != "" { // empty: the unit follows the general choice of bytes or bits
				limitUnits[key] = id
			}
		}
	}
	var colors map[string]string
	if b.LabelColors != nil {
		colors = map[string]string{}
		for l, id := range *b.LabelColors {
			l = strings.TrimSpace(l)
			if l == "" || id == "" {
				continue
			}
			if !config.ValidLabelColor(id) {
				fail(w, badInputCode("label.color_unknown", "Неизвестный цвет метки: "+id, id))
				return
			}
			colors[l] = id
		}
	}
	var router string
	if b.RouterAddress != nil {
		router = strings.TrimSpace(*b.RouterAddress)
		if ip := net.ParseIP(router); router != "" && (ip == nil || ip.To4() == nil) {
			fail(w, &core.CodedError{Code: "port.router", Args: []string{router}, Msg: "адрес роутера должен быть IPv4-адресом, например 192.168.1.1: " + router, Err: core.ErrInvalidInput})
			return
		}
	}
	if b.ListenPort != nil && s.fixedPort > 0 && *b.ListenPort != s.fixedPort {
		fail(w, &core.CodedError{Code: "port.fixed", Msg: "порт задан при запуске сервера, здесь его не поменять", Err: core.ErrInvalidInput})
		return
	}

	if b.DownLimitKBps != nil || b.UpLimitKBps != nil || b.AltDownLimitKBps != nil || b.AltUpLimitKBps != nil {
		cur := s.cfg.Get()
		pick := func(v *int, now int) int {
			if v != nil {
				return *v
			}
			return now
		}
		if err := s.m.SetLimits(pick(b.DownLimitKBps, cur.DownLimitKBps), pick(b.UpLimitKBps, cur.UpLimitKBps),
			pick(b.AltDownLimitKBps, cur.AltDownLimitKBps), pick(b.AltUpLimitKBps, cur.AltUpLimitKBps)); err != nil {
			fail(w, err)
			return
		}
	}
	if b.DataDir != nil || b.TorrentCopyDir != nil || b.LabelPaths != nil || b.MoveCompleted != nil || b.WatchDir != nil {
		cur := s.cfg.Get()
		u := core.FoldersUpdate{DataDir: cur.DataDir, TorrentCopyDir: cur.TorrentCopyDir, LabelPaths: cur.LabelPaths, MoveCompletedDir: cur.MoveCompletedDir}
		u.WatchDir = cur.WatchDir
		if b.WatchDir != nil {
			u.WatchDir = *b.WatchDir
		}
		if b.MoveCompleted != nil {
			u.MoveCompletedDir = *b.MoveCompleted
		}
		if b.DataDir != nil {
			u.DataDir = *b.DataDir
		}
		if b.TorrentCopyDir != nil {
			u.TorrentCopyDir = *b.TorrentCopyDir
		}
		if b.LabelPaths != nil {
			u.LabelPaths = *b.LabelPaths
		}
		if err := s.m.SetFolders(u); err != nil {
			fail(w, err)
			return
		}
	}
	if b.LabelColors != nil {
		if err := s.cfg.Update(func(c *config.Settings) { c.LabelColors = colors }); err != nil {
			fail(w, err)
			return
		}
	}
	if b.RouterAddress != nil {
		if err := s.m.SetRouterAddress(router); err != nil {
			fail(w, err)
			return
		}
	}
	if b.ListenPort != nil {
		if err := s.m.SetListenPort(*b.ListenPort); err != nil {
			fail(w, err)
			return
		}
	}
	if b.Network != nil {
		if err := s.m.SetNetwork(*b.Network); err != nil {
			fail(w, err)
			return
		}
	}
	if b.Preallocate != nil {
		if err := s.cfg.Update(func(c *config.Settings) { c.Preallocate = *b.Preallocate }); err != nil {
			fail(w, err)
			return
		}
	}
	if b.AltSchedule != nil {
		if err := s.m.SetAltSchedule(*b.AltSchedule); err != nil {
			fail(w, err)
			return
		}
	}
	if b.MaxActive != nil {
		if err := s.m.SetMaxActiveDownloads(*b.MaxActive); err != nil {
			fail(w, err)
			return
		}
	}
	if b.MaxSeeds != nil {
		if err := s.m.SetMaxActiveSeeds(*b.MaxSeeds); err != nil {
			fail(w, err)
			return
		}
	}
	if err := s.cfg.Update(func(c *config.Settings) {
		if b.RatioLimit != nil {
			c.RatioLimit = *b.RatioLimit
		}
		if b.CopyRemovePolicy != nil {
			c.CopyRemovePolicy = *b.CopyRemovePolicy
		}
		if b.SeedTimeLimit != nil {
			c.SeedTimeLimitMinutes = *b.SeedTimeLimit
		}
		if b.NotifyOnComplete != nil {
			c.NotifyOnComplete = *b.NotifyOnComplete
		}
		if b.TrackerIcons != nil {
			c.TrackerIcons = *b.TrackerIcons
		}
		if b.AutoUpdateCheck != nil {
			c.AutoUpdateCheck = *b.AutoUpdateCheck
		}
		if b.StartHidden != nil {
			c.StartHidden = *b.StartHidden
		}
		if b.SetupDone != nil {
			c.SetupDone = *b.SetupDone
		}
		if b.CloseToTray != nil {
			c.CloseToTray = *b.CloseToTray
		}
		if b.MinimizeToTray != nil {
			c.MinimizeToTray = *b.MinimizeToTray
		}
		if b.RememberWindow != nil {
			c.RememberWindow = *b.RememberWindow
		}
		if b.MaxChecks != nil {
			c.MaxConcurrentChecks = *b.MaxChecks
		}
		if b.MaxMoves != nil {
			c.MaxConcurrentMoves = *b.MaxMoves
		}
		if b.AddPaused != nil {
			c.Add.Paused = *b.AddPaused
		}
		if b.AddSequential != nil {
			c.Add.Sequential = *b.AddSequential
		}
		if b.AddEdgePieces != nil {
			c.Add.EdgePieces = *b.AddEdgePieces
		}
		if b.SpeedUnit != nil {
			c.SpeedUnit = *b.SpeedUnit
		}
		if b.LimitUnits != nil {
			c.LimitUnits = limitUnits
		}
		if b.Language != nil {
			c.Language = *b.Language
		}
	}); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.settingsView())
}

// altSpeed toggles the turtle mode: POST {"enabled": true|false}.
func (s *Server) altSpeed(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetAltSpeed(b.Enabled); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"enabled": b.Enabled})
}

func (s *Server) port(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.m.PortReport())
}

// portMapping switches automatic router forwarding: POST {"enabled": true|false}.
func (s *Server) portMapping(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &b); err != nil {
		fail(w, core.ErrInvalidInput)
		return
	}
	if err := s.m.SetPortMapping(b.Enabled); err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.m.PortReport())
}

func (s *Server) portRefresh(w http.ResponseWriter, r *http.Request) {
	s.m.RefreshPort()
	w.WriteHeader(http.StatusAccepted)
}

func (s *Server) stats(w http.ResponseWriter, r *http.Request) {
	down, up, ratio := s.m.GlobalRatio()
	writeJSON(w, http.StatusOK, map[string]any{
		"downloaded": down, "uploaded": up, "ratio": ratio, "periods": s.m.TrafficStats(time.Now()),
		"altSpeed": s.cfg.Get().AltSpeedActive,
	})
}
