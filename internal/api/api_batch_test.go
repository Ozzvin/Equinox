package api

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Ozzvin/equinox/internal/config"
	"github.com/Ozzvin/equinox/internal/core"
)

func TestAddDialogLabelsWithoutMainPage(t *testing.T) {
	var server *Server
	e := setup(t, func(s *Server) { server = s })
	folder := filepath.Join(e.dir, "films")
	if err := server.cfg.Update(func(s *config.Settings) {
		s.LabelPaths = map[string]string{"Films": folder, "NoFolder": ""}
		s.LabelColors = map[string]string{"Films": "violet"}
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.m.AddMagnet("magnet:?xt=urn:btih:"+strings.Repeat("12", 20), core.WithLabel("TorrentOnly"), core.WithPaused()); err != nil {
		t.Fatal(err)
	}
	read := func(method, path, body string) (map[string]string, map[string]string) {
		t.Helper()
		r := e.do(t, method, path, strings.NewReader(body), nil)
		defer r.Body.Close()
		var info struct {
			Labels      map[string]string `json:"labels"`
			LabelColors map[string]string `json:"labelColors"`
		}
		if err := json.NewDecoder(r.Body).Decode(&info); err != nil {
			t.Fatal(err)
		}
		if r.StatusCode != http.StatusOK {
			t.Fatalf("dialog response: %d", r.StatusCode)
		}
		return info.Labels, info.LabelColors
	}
	// No GET /api/torrents or /api/settings: the add window must be self-contained.
	previousColors := server.cfg.Get().LabelColors
	for _, req := range [][3]string{{"GET", "/api/add-dialog", ""}, {"PUT", "/api/add-defaults", `{"paused":true}`}} {
		labels, colors := read(req[0], req[1], req[2])
		if len(labels) != 3 || labels["Films"] != folder || colors["Films"] != "violet" {
			t.Fatalf("labels/colours: %v / %v", labels, colors)
		}
		for _, name := range []string{"NoFolder", "TorrentOnly"} {
			if path, ok := labels[name]; !ok || path != "" || !config.ValidLabelColor(colors[name]) {
				t.Fatalf("label without a folder %q: %v / %v", name, labels, colors)
			}
		}
	}
	if _, ok := server.cfg.Get().LabelPaths["TorrentOnly"]; ok {
		t.Fatal("reading dialog info must not add torrent-only labels to configured paths")
	}
	if len(previousColors) != 1 || previousColors["Films"] != "violet" {
		t.Fatal("assigning colours must not mutate a snapshot another response may be encoding")
	}
	// A selected label still reaches the batch endpoint and chooses its folder.
	r := e.do(t, "POST", "/api/add-batch", strings.NewReader(`{"items":[{"infohash":"`+strings.Repeat("34", 20)+`","options":{"label":"Films","paused":true}}]}`), nil)
	var result struct {
		Results []struct {
			OK   bool   `json:"ok"`
			Hash string `json:"hash"`
		} `json:"results"`
	}
	err := json.NewDecoder(r.Body).Decode(&result)
	r.Body.Close()
	if err != nil || r.StatusCode != http.StatusOK || len(result.Results) != 1 || !result.Results[0].OK {
		t.Fatalf("batch add: %d %+v %v", r.StatusCode, result, err)
	}
	found := false
	for _, st := range e.m.List() {
		if st.Hash == result.Results[0].Hash {
			found = true
			if st.Label != "Films" || st.SavePath != folder || !st.Paused {
				t.Fatalf("added torrent options: %+v", st)
			}
		}
	}
	if !found {
		t.Fatal("added torrent not found")
	}
	if err := server.cfg.Update(func(s *config.Settings) {
		s.LabelPaths = map[string]string{"Fresh": ""}
		s.LabelColors = map[string]string{"Fresh": "coral"}
	}); err != nil {
		t.Fatal(err)
	}
	labels, colors := read("GET", "/api/add-dialog", "")
	if _, old := labels["NoFolder"]; old || colors["Fresh"] != "coral" {
		t.Fatalf("reopened dialog must use current labels/colours: %v / %v", labels, colors)
	}
	if _, ok := labels["Fresh"]; !ok {
		t.Fatal("newly configured label is missing")
	}
}

func stageFile(t *testing.T, e *env, data []byte) (int, map[string]any) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("file", "x.torrent")
	fw.Write(data)
	mw.Close()
	r := e.do(t, "POST", "/api/stage", &body, map[string]string{"Content-Type": mw.FormDataContentType()})
	defer r.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(r.Body).Decode(&out)
	return r.StatusCode, out
}

func TestStageAndBatchAddEndpoints(t *testing.T) {
	e := setup(t)
	code, st := stageFile(t, e, seededTorrent(t, e, bytes.Repeat([]byte{6}, 64<<10)))
	if code != 201 || st["id"] == "" || st["name"] != "clip.mkv" {
		t.Fatalf("stage: %d %v", code, st)
	}
	files, _ := st["files"].([]any)
	if len(files) != 1 {
		t.Fatalf("the file list must come back: %v", st)
	}
	if code, _ := stageFile(t, e, []byte("not a torrent")); code != 400 {
		t.Fatalf("garbage must be refused: %d", code)
	}

	dest := filepath.Join(e.dir, "where")
	body, _ := json.Marshal(map[string]any{"items": []map[string]any{
		{"stage": st["id"], "options": map[string]any{"savePath": dest, "label": "Batch", "paused": true, "edgePieces": true, "skipCheck": false}},
		{"infohash": strings.Repeat("ab", 20)},
		{"infohash": "zzz"},
	}})
	r := e.do(t, "POST", "/api/add-batch", bytes.NewReader(body), nil)
	var out struct {
		Results []struct {
			OK    bool   `json:"ok"`
			Hash  string `json:"hash"`
			Error string `json:"error"`
		} `json:"results"`
	}
	_ = json.NewDecoder(r.Body).Decode(&out)
	r.Body.Close()
	if r.StatusCode != 200 || len(out.Results) != 3 || !out.Results[0].OK || !out.Results[1].OK || out.Results[2].OK || out.Results[2].Error == "" {
		t.Fatalf("batch: %d %+v", r.StatusCode, out)
	}

	deadline := time.Now().Add(5 * time.Second)
	for {
		found := false
		for _, s := range e.m.List() {
			if s.Hash == out.Results[0].Hash && s.Paused && s.Label == "Batch" && s.SavePath == dest {
				found = true
			}
		}
		if found {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the entry was not added with its options: %+v", e.m.List())
		}
		time.Sleep(50 * time.Millisecond)
	}

	for name, body := range map[string]string{"empty": `{"items":[]}`, "no body": `nope`} {
		r := e.do(t, "POST", "/api/add-batch", bytes.NewReader([]byte(body)), nil)
		r.Body.Close()
		if r.StatusCode != 400 {
			t.Errorf("%s: %d, want 400", name, r.StatusCode)
		}
	}

	// A staged file can be dropped from the list.
	_, st2 := stageFile(t, e, seededTorrent(t, e, bytes.Repeat([]byte{2}, 32<<10)))
	r = e.do(t, "DELETE", "/api/stage/"+st2["id"].(string), nil, nil)
	r.Body.Close()
	if r.StatusCode != 204 {
		t.Fatalf("unstage: %d", r.StatusCode)
	}
	b2, _ := json.Marshal(map[string]any{"items": []map[string]any{{"stage": st2["id"]}}})
	r = e.do(t, "POST", "/api/add-batch", bytes.NewReader(b2), nil)
	_ = json.NewDecoder(r.Body).Decode(&out)
	r.Body.Close()
	if len(out.Results) != 1 || out.Results[0].OK {
		t.Fatalf("a dropped entry must not be added: %+v", out)
	}
}

func TestAddDialogInfoAndDefaults(t *testing.T) {
	e := setup(t)
	r := e.do(t, "GET", "/api/add-dialog", nil, nil)
	var d struct {
		Defaults struct {
			EdgePieces bool `json:"edgePieces"`
			Sequential bool `json:"sequential"`
			Paused     bool `json:"paused"`
			SkipCheck  bool `json:"skipCheck"`
		} `json:"defaults"`
		DataDir     string `json:"dataDir"`
		Preallocate bool   `json:"preallocate"`
		MaxConns    int    `json:"maxConnsPerTorrent"`
	}
	_ = json.NewDecoder(r.Body).Decode(&d)
	r.Body.Close()
	if r.StatusCode != 200 || d.DataDir == "" || !d.Defaults.Sequential || d.MaxConns != 50 {
		t.Fatalf("dialog info: %d %+v", r.StatusCode, d)
	}

	done := filepath.Join(e.dir, "readyfolder")
	body, _ := json.Marshal(map[string]any{"paused": true, "skipCheck": true, "edgePieces": false, "moveDoneEnabled": true, "moveDone": done})
	r = e.do(t, "PUT", "/api/add-defaults", bytes.NewReader(body), nil)
	_ = json.NewDecoder(r.Body).Decode(&d)
	r.Body.Close()
	if r.StatusCode != 200 || !d.Defaults.Paused || !d.Defaults.SkipCheck || d.Defaults.EdgePieces {
		t.Fatalf("defaults not saved: %d %+v", r.StatusCode, d)
	}
	if _, err := os.Stat(done); err != nil {
		t.Fatal("the completed folder must be created")
	}
	bad, _ := json.Marshal(map[string]any{"moveDoneEnabled": true, "moveDone": filepath.Join(e.dir, "settings.json")})
	r = e.do(t, "PUT", "/api/add-defaults", bytes.NewReader(bad), nil)
	r.Body.Close()
	if r.StatusCode != http.StatusBadRequest {
		t.Fatalf("a file as folder must give 400, got %d", r.StatusCode)
	}
}
