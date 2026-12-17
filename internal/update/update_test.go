package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Ozzvin/equinox/internal/buildinfo"
)

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1.0.5", "1.0.5", 0},
		{"1.0.6", "1.0.5", 1},
		{"1.0.5", "1.0.6", -1},
		{"1.2.0", "1.10.0", -1}, // numeric, not lexical, comparison
		{"2.0", "1.9.9", 1},
		{"1.0.0", "dev", 1},
		{"dev", "1.0.0", -1},
	}
	for _, c := range cases {
		if got := compareVersions(c.a, c.b); got != c.want {
			t.Errorf("compareVersions(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestFindSum(t *testing.T) {
	sums := []byte("ABCDEF  Equinox-Setup.exe\n1234  Equinox-pc.zip\n")
	got, err := findSum(sums, "Equinox-Setup.exe")
	if err != nil || got != "abcdef" {
		t.Fatalf("findSum = %q, %v", got, err)
	}
	if _, err := findSum(sums, "missing.exe"); err == nil {
		t.Fatal("expected an error for a name not listed")
	}
}

// fakeGitHub serves a release one version ahead of the running build, with an installer and
// a matching checksum file, both from the same test server (so Install's download+verify
// path can be exercised without touching the real network).
func fakeGitHub(t *testing.T, installerBody []byte, tag string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	sum := sha256.Sum256(installerBody)
	sumLine := hex.EncodeToString(sum[:]) + "  Equinox-Setup.exe\n"

	var srv *httptest.Server
	mux.HandleFunc("/setup", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(installerBody))) // real GitHub downloads always send this
		w.Write(installerBody)
	})
	mux.HandleFunc("/manifest", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{buildinfo.Platform(): strings.TrimPrefix(tag, "v")})
	})
	mux.HandleFunc("/sums", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(sumLine)) })
	mux.HandleFunc("/release", func(w http.ResponseWriter, r *http.Request) {
		rel := ghRelease{
			TagName: tag,
			Body:    "release notes",
			HTMLURL: "https://example.invalid/releases/" + tag,
			Assets: []ghAsset{
				{Name: "Equinox-Setup.exe", URL: srv.URL + "/setup"},
				{Name: "latest.json", URL: srv.URL + "/manifest"},
				{Name: "SHA256SUMS.txt", URL: srv.URL + "/sums"},
			},
		}
		_ = json.NewEncoder(w).Encode(rel)
	})
	srv = httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestCheckReportsNewerRelease(t *testing.T) {
	old := buildinfo.Version
	buildinfo.Version = "1.0.0"
	t.Cleanup(func() { buildinfo.Version = old })

	srv := fakeGitHub(t, []byte("fake installer bytes"), "v1.0.1")
	oldURL := APIURL
	APIURL = srv.URL + "/release"
	t.Cleanup(func() { APIURL = oldURL })

	info, err := Check(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if info == nil || info.Version != "1.0.1" {
		t.Fatalf("Check = %+v, want version 1.0.1", info)
	}
}

// A release carries every platform's files, those it did not change from the release before: the manifest, not the
// tag, says which version this platform's files are, and a platform the release has nothing for gets no update.
func TestCheckTakesThePlatformsVersionFromTheManifest(t *testing.T) {
	old := buildinfo.Version
	buildinfo.Version, buildinfo.Packaging = "1.1.0", "windows" // the platform the manifests below are for, on any runner
	t.Cleanup(func() { buildinfo.Version, buildinfo.Packaging = old, "" })

	for _, c := range []struct {
		name, manifest, want string
		fails                bool
	}{
		{"this platform changed", `{"windows": "1.1.1", "umbrel": "1.1.0"}`, "1.1.1", false},
		{"this platform as it was", `{"windows": "1.1.0", "umbrel": "1.1.1"}`, "", false},
		{"nothing for this platform", `{"umbrel": "1.1.1"}`, "", false},
		{"a garbled manifest", `<html>`, "", true},
		{"not a version", `{"windows": "1.1.1-rc1"}`, "", true},
	} {
		t.Run(c.name, func(t *testing.T) {
			var srv *httptest.Server
			mux := http.NewServeMux()
			mux.HandleFunc("/release", func(w http.ResponseWriter, r *http.Request) {
				_ = json.NewEncoder(w).Encode(ghRelease{TagName: "v1.1.1", Assets: []ghAsset{
					{Name: "Equinox-Setup.exe", URL: srv.URL + "/setup"}, {Name: "SHA256SUMS.txt", URL: srv.URL + "/sums"},
					{Name: "latest.json", URL: srv.URL + "/manifest"},
				}})
			})
			mux.HandleFunc("/manifest", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(c.manifest)) })
			srv = httptest.NewServer(mux)
			t.Cleanup(srv.Close)
			oldURL := APIURL
			APIURL = srv.URL + "/release"
			t.Cleanup(func() { APIURL = oldURL })

			info, err := Check(context.Background(), true)
			if c.fails {
				if err == nil {
					t.Fatalf("Check = %+v, want an error", info)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			var got string
			if info != nil {
				got = info.Version
			}
			if got != c.want {
				t.Fatalf("update to %q, want %q", got, c.want)
			}
		})
	}
}

// A beta must not be told to "update" to the release before it: that installer would replace the real
// installation with an older program. It does not even ask GitHub.
func TestCheckSaysNothingToABetaBuild(t *testing.T) {
	old := buildinfo.Version
	buildinfo.Version = buildinfo.BetaPrefix + "1.0.17"
	t.Cleanup(func() { buildinfo.Version = old })

	srv := fakeGitHub(t, []byte("x"), "v1.0.16")
	oldURL := APIURL
	APIURL = srv.URL + "/release"
	t.Cleanup(func() { APIURL = oldURL })

	info, err := Check(context.Background(), true)
	if err != nil || info != nil {
		t.Fatalf("Check = %+v, %v, want nothing for a beta", info, err)
	}
}

func TestCheckReportsNoUpdateWhenUpToDate(t *testing.T) {
	old := buildinfo.Version
	buildinfo.Version = "1.0.5"
	t.Cleanup(func() { buildinfo.Version = old })

	srv := fakeGitHub(t, []byte("x"), "v1.0.5")
	oldURL := APIURL
	APIURL = srv.URL + "/release"
	t.Cleanup(func() { APIURL = oldURL })

	info, err := Check(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if info != nil {
		t.Fatalf("Check = %+v, want nil (already up to date)", info)
	}
}

func TestInstallVerifiesChecksumBeforeRunning(t *testing.T) {
	installerBody := []byte("fake installer bytes")
	srv := fakeGitHub(t, installerBody, "v9.9.9")

	info := &Info{Version: "9.9.9", setupURL: srv.URL + "/setup", sumsURL: srv.URL + "/sums"}
	dir := t.TempDir()

	// A real Install would exec the downloaded file, which isn't a real installer here, so
	// only check that it downloaded the right bytes and accepted the matching checksum by
	// verifying the file it wrote before the exec step would fail.
	setupPath := filepath.Join(dir, "Equinox-Setup.exe")
	if err := download(context.Background(), info.setupURL, setupPath, maxSetupBytes, nil); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(setupPath)
	if err != nil || string(got) != string(installerBody) {
		t.Fatalf("downloaded content mismatch: %v", err)
	}
	sums, err := downloadBytes(context.Background(), info.sumsURL)
	if err != nil {
		t.Fatal(err)
	}
	want, err := findSum(sums, "Equinox-Setup.exe")
	if err != nil {
		t.Fatal(err)
	}
	gotSum, err := sha256File(setupPath)
	if err != nil || gotSum != want {
		t.Fatalf("checksum mismatch: got %s, want %s (err %v)", gotSum, want, err)
	}
}

func TestDownloadReportsProgress(t *testing.T) {
	body := make([]byte, 50_000)
	srv := fakeGitHub(t, body, "v9.9.9")
	setupPath := filepath.Join(t.TempDir(), "Equinox-Setup.exe")

	var last struct{ done, total int64 }
	var calls int
	err := download(context.Background(), srv.URL+"/setup", setupPath, maxSetupBytes, func(done, total int64) {
		calls++
		last.done, last.total = done, total
	})
	if err != nil {
		t.Fatal(err)
	}
	if calls == 0 {
		t.Fatal("report must be called at least once (the final, forced call)")
	}
	if last.done != int64(len(body)) || last.total != int64(len(body)) {
		t.Fatalf("final report = %+v, want done=total=%d", last, len(body))
	}
}

func TestInstallLeavesCurrentProgressOnFailure(t *testing.T) {
	// "fake installer bytes" is not a real executable, so exec.Command(...).Start() fails once
	// Install reaches the "installing" phase — the point of this test is that CurrentProgress
	// ends up reporting that failure, not any earlier phase.
	installerBody := []byte("fake installer bytes")
	srv := fakeGitHub(t, installerBody, "v9.9.9")
	info := &Info{Version: "9.9.9", setupURL: srv.URL + "/setup", sumsURL: srv.URL + "/sums"}

	setProgress(Progress{})
	err := info.Install(context.Background(), t.TempDir(), false)
	if err == nil {
		t.Fatal("Install must fail: the downloaded bytes are not a real executable")
	}
	p := CurrentProgress()
	if p.Phase != "error" || p.Err == "" {
		t.Fatalf("CurrentProgress after a failed Install = %+v, want phase=error with a message", p)
	}
}

func TestInstallRejectsTamperedInstaller(t *testing.T) {
	srv := fakeGitHub(t, []byte("original bytes"), "v9.9.9")
	// Point setupURL at a handler that serves different bytes than what the checksum covers.
	mux := http.NewServeMux()
	mux.HandleFunc("/tampered", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("tampered bytes")) })
	tamperedSrv := httptest.NewServer(mux)
	t.Cleanup(tamperedSrv.Close)

	info := &Info{Version: "9.9.9", setupURL: tamperedSrv.URL + "/tampered", sumsURL: srv.URL + "/sums"}
	err := info.Install(context.Background(), t.TempDir(), false)
	if err == nil {
		t.Fatal("Install must refuse a download that does not match the published checksum")
	}
}

// A cached answer is reused only while it is younger than the age asked for: the period of the automatic
// check decides how often GitHub is asked, and the manual check and the timer skip the cache.
func TestCheckWithinReusesOnlyAYoungAnswer(t *testing.T) {
	old := buildinfo.Version
	buildinfo.Version = "1.0.0"
	t.Cleanup(func() { buildinfo.Version = old })

	var hits int
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/manifest" {
			_ = json.NewEncoder(w).Encode(map[string]string{buildinfo.Platform(): "1.0.1"})
			return
		}
		hits++
		_ = json.NewEncoder(w).Encode(ghRelease{TagName: "v1.0.1", Assets: []ghAsset{
			{Name: "latest.json", URL: srv.URL + "/manifest"}, {Name: "Equinox-Setup.exe", URL: "http://x/a.exe"}, {Name: "SHA256SUMS.txt", URL: "http://x/sums"},
		}})
	}))
	t.Cleanup(srv.Close)
	oldURL := APIURL
	APIURL = srv.URL
	t.Cleanup(func() { APIURL = oldURL })

	ctx := context.Background()
	if _, err := CheckWithin(ctx, true, time.Hour); err != nil || hits != 1 {
		t.Fatalf("a forced check must ask: hits %d, err %v", hits, err)
	}
	if _, err := CheckWithin(ctx, false, time.Hour); err != nil || hits != 1 {
		t.Fatalf("a young answer must be reused: hits %d, err %v", hits, err)
	}
	time.Sleep(20 * time.Millisecond)
	if _, err := CheckWithin(ctx, false, 10*time.Millisecond); err != nil || hits != 2 {
		t.Fatalf("an answer older than the age asked for must be replaced: hits %d, err %v", hits, err)
	}
}

// A release without the current metadata or installer must not be interpreted using its tag or old file names.
func TestGitHubRequiresCurrentReleaseFormat(t *testing.T) {
	oldV, oldAPI := buildinfo.Version, APIURL
	buildinfo.Version = "1.1.4"
	t.Cleanup(func() { buildinfo.Version, APIURL = oldV, oldAPI })
	for _, c := range []struct {
		name     string
		manifest bool
		setup    string
	}{
		{"no manifest", false, installerName},
		{"only a versioned installer", true, "Equinox-Setup-1.1.5.exe"},
	} {
		t.Run(c.name, func(t *testing.T) {
			var srv *httptest.Server
			srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/manifest" {
					_ = json.NewEncoder(w).Encode(map[string]string{buildinfo.Platform(): "1.1.5"})
					return
				}
				assets := []ghAsset{{Name: c.setup, URL: srv.URL + "/setup"}, {Name: "SHA256SUMS.txt", URL: srv.URL + "/sums"}}
				if c.manifest {
					assets = append(assets, ghAsset{Name: manifestName, URL: srv.URL + "/manifest"})
				}
				_ = json.NewEncoder(w).Encode(ghRelease{TagName: "v1.1.5", Assets: assets})
			}))
			defer srv.Close()
			APIURL = srv.URL
			if info, err := fetchGitHub(context.Background()); err == nil || info != nil {
				t.Fatalf("fetchGitHub = %+v, %v; want an error", info, err)
			}
		})
	}
}
