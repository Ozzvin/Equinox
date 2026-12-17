package webui

import (
	"os/exec"
	"strconv"
	"strings"
	"testing"
)

// Exercise the real add dialog and label picker with no main-page data, as in
// the separate Windows WebView. The browser dialog uses the same fresh list.
func TestAddDialogLabelsWithoutMainPage(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	b, err := files.ReadFile("static/app.js")
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	part := func(from, to string) string {
		t.Helper()
		i, j := strings.Index(src, from), strings.Index(src, to)
		if i < 0 || j <= i {
			t.Fatalf("app.js section not found: %s", from)
		}
		return src[i:j]
	}
	script := `
const assert = require("node:assert/strict");
const ADD_WINDOW = process.argv[2] === "true";
const torrents = [], settings = ADD_WINDOW ? null : {labelPaths:{Stale:""},labelColors:{Stale:"pink"}};
const window = {}, innerHeight = 900, addEventListener = () => {};
class Element {
  constructor() { this.value=""; this.checked=false; this.hidden=true; this.style={}; this.events={}; this.offsetHeight=90; }
  addEventListener(type, fn) { (this.events[type] ||= []).push(fn); }
  dispatchEvent(e) { for (const fn of this.events[e.type] || []) fn(e); if (e.bubbles && this.parent) this.parent.dispatchEvent(e); }
  setAttribute() {}
  after(box) { this.picker=box; }
  getBoundingClientRect() { return {left:10,width:160,top:100,bottom:120}; }
  querySelector() { return null; }
  showModal() { this.open=true; }
  close() { this.open=false; }
}
const fields = {}, $ = id => fields[id] ||= new Element();
const document = {createElement:()=>new Element(),querySelector:()=>$("folder-button")};
const renderAdd = () => {}, refresh = () => {}, toast = () => {}, setAoMore = () => {};
const info = {defaults:{paused:true}, dataDir:"/downloads", labels:{Films:"/films",NoFolder:"",TorrentOnly:""},
  labelColors:{Films:"violet",NoFolder:"coral",TorrentOnly:"olive"}, maxConnsPerTorrent:50};
let response = info, submitted = null, calls = 0;
async function api(method, path, body) {
  if (method === "GET" && path === "/api/add-dialog") { calls++; return response; }
  assert.equal(path,"/api/add-batch"); submitted=body; return {results:[{ok:true}]};
}
` + part("  const esc =", "  // The window made for adding torrents") +
		part("  const LABEL_COLORS =", "  function renderLabelFilter()") +
		part("  let addInfo = null;", "  // In the desktop app the dialog") +
		part("  async function openAdd(files, inline)", "  // The Linux program shows its window") +
		part("  const AO =", "  // \"Ещё\": the options") +
		part("  function labelPicker(input", "  // the first start:") +
		part("  $(\"addw-go\").onclick =", "  // drag & drop of .torrent files") + `
$("ao-label").parent = $("addw-opts");
$("addw-opts").addEventListener("input", readOpts);
$("addw-opts").addEventListener("change", readOpts);
const fire = (el, type, extra={}) => el.dispatchEvent({type,preventDefault(){},stopPropagation(){},...extra});
(async () => {
  await openAdd(undefined, true);
  adItems=[{kind:"magnet",magnet:"magnet:?xt=urn:btih:test",opts:optDefaults()}]; adSel=0;
  fillOpts();
  const input=$("ao-label"), box=input.picker;
  fire(input,"focus");
  assert.equal(box.hidden,false,"the add window must offer labels without torrents/settings");
  for (const label of Object.keys(info.labels)) assert.ok(box.innerHTML.includes(">"+label+"</span>"));
  assert.ok(!box.innerHTML.includes("Stale"),"use the fresh dialog list in the browser too");
  assert.ok(box.innerHTML.includes("lc-violet"));
  assert.ok(box.innerHTML.includes("lc-coral"));
  assert.ok(box.innerHTML.includes("lc-olive"));
  // Select with the keyboard; real bubbling updates the entry and its folder hint.
  fire(input,"keydown",{key:"ArrowDown"}); fire(input,"keydown",{key:"Enter"});
  assert.equal(input.value,"Films"); assert.equal(adCur().opts.label,"Films");
  assert.equal($("ao-save").placeholder,"папка метки: /films");
  await $("addw-go").onclick();
  assert.equal(submitted.items[0].options.label,"Films");
  assert.equal(submitted.items[0].options.paused,true);
  // Reopen after labels and colours changed on the main page.
  response={...info,labels:{'Fresh <label>':"",NoFolder:""},labelColors:{'Fresh <label>':"purple",NoFolder:"brown"}};
  await openAdd(undefined,true);
  adItems=[{kind:"magnet",opts:optDefaults()}]; adSel=0; fillOpts();
  fire(input,"click");
  assert.equal(calls,2); assert.ok(!box.innerHTML.includes(">Films</span>"));
  assert.ok(box.innerHTML.includes("Fresh &lt;label&gt;")); assert.ok(box.innerHTML.includes("lc-purple"));
  // Filter and select a label without a folder by mouse.
  input.value="nof"; fire(input,"input");
  assert.ok(!box.innerHTML.includes("Fresh")); assert.ok(box.innerHTML.includes("lc-brown"));
  fire(box,"mousedown",{target:{closest:()=>({dataset:{lp:"0"}})}});
  assert.equal(input.value,"NoFolder"); assert.equal(adCur().opts.label,"NoFolder");
  assert.equal($("ao-save").placeholder,"по умолчанию: /downloads");
  fire(input,"click"); fire(input,"keydown",{key:"Escape"}); assert.equal(box.hidden,true);
  // The other label control still uses main-page data.
  fire($("lb-input"),"focus");
  assert.equal($("lb-input").picker.hidden,ADD_WINDOW);
  if (!ADD_WINDOW) assert.ok($("lb-input").picker.innerHTML.includes("Stale"));
})().catch(err => { console.error(err); process.exitCode=1; });
`
	for _, windowOnly := range []bool{true, false} {
		t.Run("add_window="+strconv.FormatBool(windowOnly), func(t *testing.T) {
			cmd := exec.Command(node, "-", strconv.FormatBool(windowOnly))
			cmd.Stdin = strings.NewReader(script)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("add dialog labels: %v\n%s", err, out)
			}
		})
	}
}
