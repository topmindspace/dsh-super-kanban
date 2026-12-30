import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../client.js", import.meta.url), "utf8");
function fixture(extra = {}) {
  let plugin, host, loaded = 0, unload = () => {};
  const registrations = new Map(), waiters = [];
  const services = { locale: { getSnapshot: () => ({active:"en"}) }, slots: {
    inject(_, register) { const it=register(); if(it?.next) Array.from(it); },
    register({name}, render) { registrations.set(name,render); },
  }, layout: {}, sessions: {}, conversation: {}, uiWorkspace: {}, ...extra };
  const React = {Component:class {}, createElement:(type,props,...children)=>({type,props,children})};
  const window = { __ModuleLoader__: { load({factory}) { plugin=factory(() => React); } } };
  // Match older web views with AbortController but no static AbortSignal helpers.
  vm.runInNewContext(source, {window, URL, AbortController, setTimeout, clearTimeout});
  const refresh = () => {
    for (const w of waiters) {
      const ready=w.keys.every(key=>services[key]!==undefined);
      if (ready && !w.off) {
        const ds=[]; w.off=()=>{for (const d of ds.reverse()) d();};
        const scoped={get:name=>services[name], sidebarRightTabs:services.sidebarRightTabs,
          effect(fn){const d=fn(); if(typeof d==="function")ds.push(d);}};
        w.start(scoped);
      } else if (!ready && w.off) {w.off();w.off=null;}
    }
  };
  if (plugin.inject.every(k=>services[k]!==undefined)) {
    ++loaded;
    plugin.apply({get:name=>services[name], slots:services.slots, sidebarRightTabs:services.sidebarRightTabs,
      effect(setup, label) { if (label === "super-kanban: cleanup") unload = setup(); }, inject(keys,start){waiters.push({keys,start,off:null});refresh();}});
    const page=registrations.get("main")({});
    host=page.props.render().children[0].props.host;
  }
  return {loaded,host,registrations,services,refresh,unload: () => unload()};
}

test("DSH without its optional sidebar/files still mounts the main board; providers appear and retire without reloading it", async () => {
  const f=fixture();
  assert.equal(f.loaded,1); assert(f.registrations.has("main"));
  assert.equal(await f.host.openSide("s","page"),false);
  assert.equal(await f.host.canOpenNativeFile(),false);
  let tabs=0,signals=0;
  const off=f.host.watchNativeFiles(()=>signals++);
  const registry={register(){++tabs;return ()=>--tabs;}};
  f.services.sidebarRightTabs=registry;
  f.refresh();assert.equal(tabs,0);
  f.services.sidebarRight={openTab(){},mounted:{getSnapshot:()=>"s"}};
  f.refresh();assert.equal(tabs,1);
  const session={openWorkspacePath:async()=>({ok:true,value:{opened:true}}),canOpenWorkspacePath:async()=>({ok:true,value:true})};
  f.services["remote.session"]=session;f.services.remote={session};
  f.refresh();assert.equal(await f.host.canOpenNativeFile(),false);
  const files={stat:async()=>({ok:true,value:{absolutePath:"/verified/report.md"}})};
  f.services["remote.workspaceFiles"]=files; f.services.remote.workspaceFiles=files;
  f.refresh();assert.equal(await f.host.canOpenNativeFile(),true);assert.equal(signals,1);
  assert.equal(await f.host.openNativeFile("report.md","open","s"),true);
  delete f.services.sidebarRight;delete f.services["remote.workspaceFiles"];delete f.services.remote.workspaceFiles;
  f.refresh();assert.equal(tabs,0); assert.equal(signals,2);assert(f.registrations.has("main"));
  assert.equal(await f.host.openNativeFile("/alias/report.md","open","s"),false);
  off();f.refresh();assert.equal(signals,2);
});

test("DSH 0.3 desktopFiles takes priority without replaying denied or stale actions on the legacy API", async () => {
  let legacy = 0, allow = false;
  const seen = [], pending = Promise.withResolvers();
  const session = {
    canOpenWorkspacePath: async () => ({ ok: true, value: true }),
    openWorkspacePath: async () => { legacy++; return { ok: true, value: { opened: true } }; },
  };
  const desktopFiles = {
    canOpen: async () => ({ ok: true, value: allow }),
    open: async (request, signal) => {
      assert.ok(signal instanceof AbortSignal);
      seen.push({ ...request });
      return { ok: allow, value: { opened: allow } };
    },
  };
  const workspaceFiles = { stat: async (id) => id === "wait" ? pending.promise : { ok: true, value: { absolutePath: "/verified/report.md" } } };
  const f = fixture({ remote: { session, desktopFiles, workspaceFiles }, "remote.session": session,
    "remote.desktopFiles": desktopFiles, "remote.workspaceFiles": workspaceFiles });
  assert.equal(await f.host.canOpenNativeFile(), false);
  assert.equal(await f.host.openNativeFile("/file.md", "open"), false);
  allow = true;
  assert.equal(await f.host.canOpenNativeFile(), true);
  assert.equal(await f.host.openNativeFile("report.md", "reveal", "source"), true);
  const stale = f.host.openNativeFile("report.md", "open", "wait");
  delete f.services["remote.desktopFiles"];
  f.refresh();
  pending.resolve({ ok: true, value: { absolutePath: "/verified/report.md" } });
  assert.equal(await stale, false);
  assert.deepEqual(seen, [{ path: "/file.md" }, { path: "/verified/report.md", action: "reveal" }]);
  assert.equal(legacy, 0);
  assert.equal(await f.host.openNativeFile("/file.md", "open"), true);
  assert.equal(legacy, 1);
});

test("DSH alpha.2 resolves WorkspaceLocation on the source session, keeping remote files out of native apps", async () => {
  const stats = [], opened = [], previews = [];
  const workspaceFiles = { async stat(id, location, signal) {
    assert.ok(signal instanceof AbortSignal);
    stats.push([id, { ...location }]);
    return { ok: id !== "denied", value: { absolutePath: "/verified/report.md" } };
  } };
  const desktopFiles = { canOpen: async () => ({ ok: true, value: true }),
    open: async request => { opened.push({ ...request }); return { ok: true, value: { opened: true } }; } };
  const byId = { local: { cwd: "/old", projectionValues: { workingDirectory: "/current" } },
    windows: { cwd: "C:\\docs\\" }, other: { cwd: "/unrelated" } };
  let mounted = "local";
  const remote = { id: "host/a #1", cwd: "/remote" };
  const f = fixture({
    typert: { remotes: { get: key => key === "workspaceFiles/stat" ? { parameters: [{}, { name: "location" }] } : undefined } },
    remote: { desktopFiles, workspaceFiles }, "remote.desktopFiles": desktopFiles, "remote.workspaceFiles": workspaceFiles,
    sessions: { list: { getSnapshot: () => ({ byId }) }, binding: id => id === "remote" && mounted === id
      ? { session: { projections: { faceOf: key => ({ getSnapshot: () => key === "workingDirectoryHost" ? remote : null }) } } }
      : undefined },
    uiWorkspace: { openSession(id) { mounted = id; } },
    sidebarRight: { mounted: { getSnapshot: () => mounted }, openResource: address => previews.push(address) },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }) } },
  });
  assert.equal(await f.host.openNativeFile("./report.md", "reveal", "local"), true);
  assert.equal(await f.host.openNativeFile("file.txt", "open", "windows"), true);
  assert.equal(await f.host.openNativeFile("/archived/x.txt", "open", "denied"), false);
  assert.equal(await f.host.openNativeFile("report.md", "open", "unknown"), false);
  assert.equal(await f.host.openNativeFile("../report.md", "open", "local"), false);
  assert.equal(await f.host.openResource("local", "./sheet #1.md"), true);
  assert.equal(f.host.isLocalFileTarget("local", "report.md"), true);
  assert.equal(await f.host.openResource("remote", "report.md"), true);
  assert.equal(f.host.isLocalFileTarget("remote", "/remote/report.md"), false);
  assert.equal(await f.host.openNativeFile("/remote/report.md", "open", "remote"), false);
  assert.deepEqual(stats, [["local", { path: "/current/report.md" }], ["windows", { path: "C:\\docs\\file.txt" }],
    ["denied", { path: "/archived/x.txt" }]]);
  assert.deepEqual(opened, [{ path: "/verified/report.md", action: "reveal" }, { path: "/verified/report.md" }]);
  assert.deepEqual(previews, ["dsh-resource://file/session/local//current/sheet%20%231.md",
    "dsh-resource://file/session/remote//remote/report.md?host=host%2Fa%20%231"]);
  const late = Promise.withResolvers();
  workspaceFiles.stat = () => late.promise;
  const pending = f.host.openNativeFile("report.md", "open", "local");
  byId.local.projectionValues.workingDirectory = "/moved";
  late.resolve({ ok: true, value: { absolutePath: "/current/report.md" } });
  assert.equal(await pending, false);
  assert.equal(opened.length, 2, "a changed workspace invalidates a pending relative target");
});

test("a proof check stats one source without navigation, reading, opening or retrying on a different host", async () => {
  const calls = [], blocked = () => assert.fail("inspection must not open, navigate or read");
  const controller = new AbortController(), pending = Promise.withResolvers();
  const desktopFiles = { canOpen: blocked, open: blocked };
  const workspaceFiles = {
    stat(id, location, signal) {
      calls.push([id, location.path]);
      assert.equal(signal, controller.signal);
      if (id === "wait") return pending.promise;
      if (id === "current") return { ok: true, value: { absolutePath: location.path, version: "file-generation", bytes: 16 } };
      return { ok: false, error: { code: "workspace-file/" + id } };
    },
    read: blocked,
  };
  const f = fixture({
    typert: { remotes: { get: key => key === "workspaceFiles/stat" ? { parameters: [{}, { name: "location" }] } : null } },
    remote: { desktopFiles, workspaceFiles }, "remote.desktopFiles": desktopFiles, "remote.workspaceFiles": workspaceFiles,
    sessions: { binding: id => id === "remote" && { session: { projections: {
      faceOf: () => ({ getSnapshot: () => ({ id: "remote", cwd: "/sample" }) }),
    } } } },
    uiWorkspace: { openSession: blocked }, sidebarRight: { openResource: blocked },
  });
  const check = (id, path = "/sample/result.txt") => f.host.statProofFile(id, path, controller.signal);
  for (const [code, state] of [["current", "present"], ["not-found", "missing"], ["host-not-authorized", "denied"],
    ["outside-workspace", "denied"], ["not-regular-file", "irregular"], ["host-unavailable", "unknown"]]) {
    assert.equal((await check(code)).state, state);
  }
  assert.equal((await check("remote")).state, "unknown");
  assert.equal((await check("current", "../result.txt")).state, "unknown");
  const delayed = check("wait");
  delete f.services["remote.desktopFiles"];
  f.refresh();
  pending.resolve({ ok: true, value: { absolutePath: "/sample/result.txt", version: "old" } });
  assert.equal((await delayed).state, "stale");
  assert.equal(calls.length, 7);
  assert.equal(calls.every(([, path]) => path === "/sample/result.txt"), true);
});

test("task terminal reveals only the card's mounted source; no terminals for unlinked cards, missing kinds or superseding selection",async()=>{
  const opened=[],moves=[];let mounted, selected=null, registered=true, supersede=false;
  const mountedView={getSnapshot:()=>mounted};
  const sidebar={mounted:mountedView,openTab(kind,options){opened.push([kind,mounted,options]);}};
  const tabs={get:()=>registered?{}:undefined,register(){}};
  const f=fixture({ sidebarRight:sidebar, sidebarRightTabs:tabs, remote:{}, "remote.session":{}, "remote.workspaceFiles":{},
    layout:{panelInfo:{getSnapshot:()=>({activePanelId:selected})}},
    uiWorkspace:{openSession(s){moves.push(s); selected=null;setTimeout(()=>{mounted=supersede?"other-choice":s;},8);}}});
  assert(f.host);
  mounted="unrelated";
  assert.equal(await f.host.openTerminal(""),false);assert.deepEqual(opened,[]);
  registered=false;assert.equal(await f.host.openTerminal("source"),false);assert.deepEqual(moves,[]);
  registered=true;mounted=undefined;selected="super-kanban";
  assert.equal(await f.host.openTerminal("source"),true);
  assert.deepEqual(moves,["source"]);assert.deepEqual(opened.map(([k,s])=>[k,s]),[["terminal","source"]]);
  assert.equal(Object.keys(opened[0][2]?.params??{}).length,0,"must not run a command");
  opened.length=0; mounted="unrelated";supersede=true;
  assert.notEqual(await f.host.openTerminal("later-source"),true);
  assert.deepEqual(opened,[]);
  delete sidebar.mounted; assert.equal(await f.host.openTerminal("unproven"),false);
  assert.deepEqual(moves,["source","later-source"]);
});

function archiveFixture() {
  let snapshot={phase:"ready",state:"idle",archivedSessionIds:[]};
  const listeners=new Set(), calls=[], ids=[];let mounted;
  const set=(patch)=>{snapshot={...snapshot,...patch};for(const l of listeners)l();};
  const list={getSnapshot:()=>snapshot,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);}};
  const ui={
    async archiveSession(...args){calls.push(["archive",...args]);ids.push(args[0]);set({archivedSessionIds:[...ids]});},
    async unarchiveSession(...args){calls.push(["restore",...args]);ids.splice(ids.indexOf(args[0]),1);set({archivedSessionIds:[...ids]});},
    openSession(...args){calls.push(["open",...args]);mounted=args[0];}, // actual rc.5 contract: void on success
  };
  const {host,services}=fixture({workspaces:{list},uiWorkspace:ui,sidebarRight:{mounted:{getSnapshot:()=>mounted}}});
  return {host,services,ui,list,set,calls};
}

test("archive bridge uses only ready native state, the one-argument non-forcing mutation, and explicit restore before open",async()=>{
  const {host,set,calls}=archiveFixture();let notified=0;
  const stop=host.watchNativeArchive(()=>notified++);
  assert.equal(host.nativeArchiveState("s"),"active");
  assert.equal(host.nativeArchiveRevision(),"ready:");
  set({phase:"pending"});assert.equal(host.nativeArchiveState("s"),"unknown");
  assert.equal(host.nativeArchiveRevision(),"unknown");
  assert.equal((await host.changeNativeArchive("s",true)).ok,false);assert.deepEqual(calls,[]);
  set({phase:"ready",state:"error"});assert.equal(host.nativeArchiveState("s"),"unknown");
  set({state:"idle",archivedSessionIds:null});assert.equal(host.nativeArchiveState("s"),"unknown");
  set({archivedSessionIds:["b","a"]});
  const revAB = host.nativeArchiveRevision();
  const mutableIds = ["a","b"];
  set({archivedSessionIds:mutableIds});
  assert.equal(host.nativeArchiveRevision(), revAB, "reordering archivedSessionIds keeps the same archive revision");
  mutableIds[1] = "s";
  assert.notEqual(host.nativeArchiveRevision(), revAB, "reused arrays can change in place without changing length");
  assert.equal(host.nativeArchiveState("s"), "archived");
  set({archivedSessionIds:[]});
  assert.equal((await host.changeNativeArchive("s",true)).ok,true);
  assert.equal((await host.changeNativeArchive("s",true)).reason,"unchanged");
  assert.equal(host.nativeArchiveState("s"),"archived");
  assert.equal((await host.openNativeArchiveSession("s")).ok,false);
  assert.deepEqual(calls,[["archive","s"]],"do not send stopActivity or restore during inspection");
  assert.equal((await host.changeNativeArchive("s",false)).ok,true);
  assert.equal((await host.openNativeArchiveSession("s")).ok,true);
  assert.deepEqual(calls,[["archive","s"],["restore","s"],["open","s"]]);
  const n=notified;assert(n>=5);stop();set({phase:"pending"});assert.equal(notified,n);
});

test("archive refusals, unavailable methods and stale success do not claim success, stop work, or open any other session",async()=>{
  const {host,set,ui,calls}=archiveFixture();
  for(const [native,reason] of [["workspace/session-active","active-work"],["remote-access/denied","denied"],["session/not-found","not-found"],["other","failed"]]){
    ui.archiveSession=async(...args)=>{assert.deepEqual(args,["s"]);throw Object.assign(new Error("refused"),{name:"WorkspaceArchiveError",rpcError:{code:native}});};
    assert.equal((await host.changeNativeArchive("s",true)).reason,reason);
  }
  delete ui.archiveSession;assert.equal((await host.changeNativeArchive("s",true)).reason,"unavailable");
  ui.archiveSession=async()=>{};assert.equal((await host.changeNativeArchive("s",true)).reason,"unconfirmed");
  set({archivedSessionIds:["s"]});
  ui.unarchiveSession=async()=>{throw Error("workspace session unarchive failed: remote-access/denied: not allowed");};
  assert.equal((await host.changeNativeArchive("s",false)).reason,"denied");
  assert.equal((await host.openNativeArchiveSession("s")).ok,false);assert.deepEqual(calls,[]);
  const noCapability=fixture().host;
  assert.equal(noCapability.nativeArchiveState("s"),"unknown");assert.equal((await noCapability.changeNativeArchive("s",true)).ok,false);
});

test("duplicate/racing native mutations are not replayed, and archive-aware opening awaits host acceptance",async()=>{
  const {host,ui,set}=archiveFixture();let finish,attempts=0;
  ui.archiveSession=()=>{++attempts;return new Promise(resolve=>{finish=resolve;});};
  const first=host.changeNativeArchive("s",true);
  assert.equal((await host.changeNativeArchive("s",true)).ok,false);assert.equal((await host.changeNativeArchive("s",false)).ok,false);
  assert.equal(attempts,1);set({archivedSessionIds:["s"]});finish();assert.equal((await first).ok,true);
  set({archivedSessionIds:[]});let opened=false;
  ui.openSession=()=>new Promise(resolve=>{finish=resolve;});
  const pending=host.openNativeArchiveSession("s").then(r=>{opened=true;return r;}); await Promise.resolve();
  assert.equal(opened,false);finish(false);assert.equal((await pending).ok,false);
  const races=host.openNativeArchiveSession("s");set({archivedSessionIds:["s"]});finish();assert.equal((await races).ok,false);
  set({archivedSessionIds:[]});ui.openSession=async()=>{throw Error("navigation failed");};
  assert.equal((await host.openNativeArchiveSession("s")).ok,false);
});


test("Cordis can return a new traced UI proxy on every lookup; verify the native state and mounted ID, not proxy identity",async()=>{
  const {host,services,ui}=archiveFixture();
  Object.defineProperty(services,"uiWorkspace",{get:()=>new Proxy(ui,{})});
  assert.equal((await host.changeNativeArchive("record",true)).ok,true);
  assert.equal((await host.changeNativeArchive("record",false)).ok,true);
  let mounted="prior";services.sidebarRight={mounted:{getSnapshot:()=>mounted}};
  ui.openSession=()=>{setTimeout(()=>{mounted="record";},15);};
  assert.equal((await host.openNativeArchiveSession("record")).ok,true);
  mounted="different";ui.openSession=()=>{};
  assert.equal((await host.openNativeArchiveSession("record")).reason,"unconfirmed");
});

test("a restore-open needs foreground identity, not a retained session behind another panel or an unverifiable void", async () => {
  const {host,services,ui}=archiveFixture(); ui.openSession=()=>{};delete services.sidebarRight;
  let panel="settings",rows={s:{id:"s",retainedBy:{mainView:1}}};
  services.layout={panelInfo:{getSnapshot:()=>({activePanelId:panel})}};
  services.sessions={list:{getSnapshot:()=>({phase:"ready",byId:rows})}};
  assert.equal((await host.openNativeArchiveSession("s")).reason,"unconfirmed");
  panel=null;
  assert.equal((await host.openNativeArchiveSession("s")).reason,"opened","no optional sidebar: exact retained main + foreground conversation");
  services.sidebarRight={mounted:{getSnapshot:()=>undefined}};
  assert.equal((await host.openNativeArchiveSession("s")).reason,"unconfirmed","mounted observable takes priority over cached main");
  delete services.sidebarRight;rows={...rows,w:{id:"w",retainedBy:{mainView:1}}};
  assert.equal((await host.openNativeArchiveSession("s")).reason,"unconfirmed","an ambiguous fallback is not evidence");
  delete services.sessions;delete services.layout.panelInfo;
  assert.equal((await host.openNativeArchiveSession("s")).reason,"unconfirmed");
});

test("file preview never writes A's file into B's initially empty right sidebar or trusts a private screen method", async () => {
  let mounted="B";const moves=[],opens=[];
  const services={uiWorkspace:{openSession(id){moves.push(id); mounted=id;}},
    layout:{panelInfo:{getSnapshot:()=>({activePanelId:null})}},
    sidebarRight:{mounted:{getSnapshot:()=>mounted},screen:()=>undefined,
      openResource(url){opens.push([mounted,url]);}}};
  const {host}=fixture(services);
  assert.equal(await host.openResource("A","artifact.md"),true);
  assert.deepEqual(moves,["A"]);assert.deepEqual(opens,[["A","dsh-resource://file/session/A/artifact.md"]]);
  delete services.sidebarRight.mounted;mounted="B";
  assert.equal(await host.openResource("A","other.md"),false);assert.equal(opens.length,1); assert.deepEqual(moves,["A"]);
});

test("a different native navigation while file preview is pending cancels it without re-opening the source",async()=>{
  let mounted="B",panel=null,signal=null;const opens=[],moves=[];
  const {host}=fixture({uiWorkspace:{openSession(id){moves.push(id);}}, layout:{
    beginNavigation(){signal?.abort();signal=new AbortController();return signal.signal;},panelInfo:{getSnapshot:()=>({activePanelId:panel})}},
    sidebarRight:{mounted:{getSnapshot:()=>mounted},screen:()=>({sessionId:mounted}),openResource(url){opens.push([mounted,url]);}}});
  const pending=host.openResource("A","artifact.md");
  setTimeout(()=>{signal?.abort();panel="settings";mounted="A";},10);
  assert.equal(await pending,false); assert.deepEqual(opens,[]); assert.deepEqual(moves,["A"]);
});


function draftHandoffFixture() {
  let panel = null, mounted = "first", ready = false, nav, draft = "";
  const moves = [], writes = [];
  const sessions = { binding: id => ready ? { sessionId: id } : undefined };
  const f = fixture({ sessions,
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: panel }) },
      beginNavigation() { nav?.abort(); nav = new AbortController(); return nav.signal; } },
    sidebarRight: { mounted: { getSnapshot: () => mounted } },
    uiWorkspace: { openSession(id) { nav?.abort(); moves.push(id); mounted = id; panel = null; } },
    conversation: {input: {requestDraftInitialization(binding, options) {
      assert.equal(options.whenDraftExists, "keep");
      writes.push([binding.sessionId, options.prompt]);
      if (draft) return "preserved";
      draft = options.prompt; return "applied";
    }}},
  });
  return { ...f, moves, writes, sessions, ready() { ready = true; }, getDraft: () => draft,
    select(id) { f.services.uiWorkspace.openSession(id); }, cover() { nav?.abort(); panel = "settings"; } };
}

test("draft handoff only writes into the foreground and preserves an existing native draft", async () => {
  const f = draftHandoffFixture(); f.ready();
  assert.equal((await f.host.placeDraft("source", "first draft")).result, "applied");
  assert.equal((await f.host.placeDraft("source", "second draft")).result, "preserved");
  assert.equal(f.getDraft(), "first draft");
  assert.deepEqual(f.writes, [["source","first draft"],["source","second draft"]]);
});

test("a navigation, new draft attempt or plugin unload cancels a late retained binding without writing", async () => {
  for (const reason of ["session", "panel", "unload", "replacement"]) {
    const f = draftHandoffFixture();
    const stale = f.host.placeDraft("source", "withdrawn");
    if (reason === "session") f.select("other");
    if (reason === "panel") f.cover();
    if (reason === "unload") f.unload();
    const newer = reason === "replacement" && f.host.placeDraft("source", "newest");
    f.ready();
    const result = await stale;
    assert.equal(result.ok, false, reason);
    assert.equal(result.reason, "superseded", reason);
    if (newer) assert.equal((await newer).result, "applied");
    assert.deepEqual(f.writes, newer ? [["source", "newest"]] : [], reason);
  }
});

test("without a sidebar a binding alone is not a visible session; only one foreground mainView may accept a draft", async () => {
  const f = draftHandoffFixture(); f.ready(); delete f.services.sidebarRight;
  const refusal = await f.host.placeDraft("source", "background");
  assert.equal(refusal.ok, false); assert.deepEqual(f.writes, []);
  f.sessions.list = { getSnapshot: () => ({ phase: "ready", byId: { source: { retainedBy: { mainView: 1 } } } }) };
  assert.equal((await f.host.placeDraft("source", "visible")).result, "applied");
  assert.deepEqual(f.writes, [["source","visible"]]);
});

test("terminal reveals a covered retained source and uses the current tab kind across service wrappers", async () => {
  let panel = "super-kanban", mounted = "source", registered = true;
  const calls = [], selections = [];
  const sidebar = { mounted: { getSnapshot: () => mounted }, openTab(kind, options) { calls.push([mounted, kind, Object.keys(options.params)]); } };
  const f = fixture({ sidebarRight: sidebar, sidebarRightTabs: { register() {}, get: () => registered ? {} : undefined },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: panel }) } },
    uiWorkspace: { openSession(id) { selections.push(id); panel = null; if (id === "late") setTimeout(() => { registered = false; mounted = id; }, 5); } },
  });
  Object.defineProperty(f.services, "sidebarRight", {get: () => new Proxy(sidebar,{})});
  assert.equal(await f.host.openTerminal("source"), true);
  assert.deepEqual(selections, ["source"]); assert.deepEqual(calls, [["source", "terminal", []]]);
  assert.equal(await f.host.openTerminal("late"), false);
  assert.deepEqual(calls, [["source", "terminal", []]], "must not open a removed terminal provider");
});

test("ordinary session opening preserves the rc.5 void contract without turning refusals or rejections into success", async () => {
  const calls = [];
  const ui = { openSession(id) { calls.push(id); } };
  const { host } = fixture({ uiWorkspace: ui });
  assert.equal(host.openSession("s"), true, "synchronous void is an accepted dispatch, not a mount guarantee");
  assert.equal(host.openSession(" "), false);
  assert.deepEqual(calls, ["s"]);
  for (const value of [false, { ok: false }]) {
    ui.openSession = () => value;
    assert.equal(host.openSession("s"), false);
    ui.openSession = async () => value;
    assert.equal(await host.openSession("s"), false);
  }
  ui.openSession = () => { throw Error("fixture refusal"); };
  assert.equal(host.openSession("s"), false);
  ui.openSession = async () => { throw Error("fixture refusal"); };
  assert.equal(await host.openSession("s"), false);
  ui.openSession = async () => {};
  assert.equal(await host.openSession("s"), true);
});

test("ordinary open receipts cannot act on a later board navigation, different native foreground or retired plugin", async () => {
  for (const action of ["panel", "ordinary", "native", "dispose"]) {
    const pending = Promise.withResolvers();
    let panel = null, current = "before", count = 0;
    const f = fixture({ layout: { panelInfo: { getSnapshot: () => ({activePanelId: panel}) },
      selectPanel(value) { panel = value; } }, sidebarRight: { mounted: { getSnapshot: () => current } },
      uiWorkspace: { openSession(id) { ++count; return id === "first" ? pending.promise : undefined; } } });
    const opening = f.host.openSession("first");
    if (action === "panel") f.host.openPage();
    if (action === "ordinary") assert.equal(f.host.openSession("newer"), true);
    if (action === "native") current = "other";
    if (action === "dispose") f.unload();
    pending.resolve({ ok: true });
    assert.equal(await opening, null, action);
    if (action === "dispose") { assert.equal(f.host.openSession("again"), false); assert.equal(count, 1); }
  }
});

test("current session excludes covered conversations; without a sidebar only one ready foreground mainView qualifies", () => {
  let panel = "preferences", mounted = "previous", phase = "ready";
  let rows = { previous: { retainedBy: {mainView: 1} }, background: { retainedBy: {other: 1} } };
  const { host, services } = fixture({ layout: {panelInfo: {getSnapshot: () => ({activePanelId: panel})}},
    sessions: { list: {getSnapshot: () => ({phase, byId: rows})} },
    sidebarRight: {mounted: {getSnapshot: () => mounted}, screen: () => ({sessionId:"stale"})} });
  assert.equal(host.currentSession(), null, "a visible global panel covers the retained sidebar conversation");
  panel = null; assert.equal(host.currentSession(), "previous");
  mounted = null; assert.equal(host.currentSession(), null, "an explicitly empty mount must win over stale screen/retains");
  delete services.sidebarRight;
  assert.equal(host.currentSession(), "previous", "optional sidebar absent");
  panel = "settings"; assert.equal(host.currentSession(), null);
  panel = undefined; assert.equal(host.currentSession(), null, "unknown layout cannot prove a retained conversation is visible");
  panel = null; phase = "pending"; assert.equal(host.currentSession(), null);
  phase = "ready"; rows = { ...rows, alternative: {retainedBy: {mainView: 1}} };
  assert.equal(host.currentSession(), null, "no arbitrary first session");
  panel = undefined; services.sidebarRight = {screen: () => ({sessionId: "legacy-screen"})};
  assert.equal(host.currentSession(), "legacy-screen", "a legacy host's visible screen still works");
});

test("new-workspace drafts remain owned by the active request and plugin; a real host refusal is not a cancellation", async () => {
  let release = Promise.withResolvers(), mode = "delay";
  const written = [];
  const f = fixture({ uiWorkspace: { async openWorkspace(id, prepare) {
    if (mode === "refuse") return {ok:false};
    if (mode === "error") throw new Error("workspace unavailable");
    if (id === "old") await release.promise;
    prepare(id);
  } }, sessions: { binding: id => ({ id }) }, conversation: { input: { requestDraftInitialization(binding, { prompt }) {
    written.push([binding.id, prompt]); return "applied";
  } } } });
  const old = f.host.prepareSession("old", "abandoned");
  assert.equal((await f.host.prepareSession("new", "current")).sessionId, "new");
  release.resolve(); assert.equal((await old).reason, "superseded");
  mode = "refuse"; assert.equal(await f.host.prepareSession("refused", "no"), null);
  mode = "error"; await assert.rejects(f.host.prepareSession("missing", "no"), /workspace unavailable/);
  mode = "delay"; release = Promise.withResolvers();
  const retired = f.host.prepareSession("old", "after unload"); f.unload(); release.resolve();
  assert.equal((await retired).reason, "superseded");
  assert.equal((await f.host.prepareSession("retired", "no")).reason, "superseded");
  assert.deepEqual(written, [["new", "current"]]);
});

test("floating review follows native foreground events, coverage loss and disposal without stale listeners", async () => {
  const store = initial => {
    let value = initial;
    const listeners = new Set();
    return {
      getSnapshot: () => value,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      change(next) { value = next; for (const listener of [...listeners]) listener(); },
      size: () => listeners.size,
    };
  };
  const panels = store({activePanelId:null}), mounted = store("alpha");
  const sessions = store({phase:"ready",byId:{backup:{retainedBy:{mainView:1}}}});
  const f = fixture({layout:{panelInfo:panels},sidebarRight:{mounted},sessions:{list:sessions}});
  await Promise.resolve(); // initial optional-provider announcement
  const foreground = [], observed = [];
  const stop = f.host.watchCurrentSession(() => foreground.push(f.host.currentSession()), ok => observed.push(ok));
  assert.deepEqual(observed,[true]);
  assert.deepEqual(foreground,["alpha"]);
  assert.deepEqual([panels.size(),mounted.size(),sessions.size()],[1,1,0]);
  panels.change({activePanelId:"settings"}); mounted.change("beta"); panels.change({activePanelId:null});
  assert.deepEqual(foreground,["alpha",null,null,"beta"]);

  delete f.services.sidebarRight; f.refresh(); await Promise.resolve();
  assert.deepEqual([panels.size(),mounted.size(),sessions.size()],[1,0,1]);
  assert.equal(foreground.at(-1),"backup");
  f.services.sidebarRight={screen:()=>({sessionId:"older"})}; f.refresh(); await Promise.resolve();
  assert.equal(observed.at(-1),false,"screen() has no observable session state; remain on the legacy fallback");
  assert.equal(foreground.at(-1),"older");
  assert.deepEqual([panels.size(),mounted.size(),sessions.size()],[1,0,0]);

  f.unload(); stop();
  assert.deepEqual([panels.size(),mounted.size(),sessions.size()],[0,0,0]);
  const length=foreground.length;
  panels.change({activePanelId:null}); mounted.change("late");
  assert.equal(foreground.length,length,"late old host events may not restore a retired session");
});

test("sidebar, terminal and resource previews honor a real refusal, including async providers, instead of acknowledging the request object", async () => {
  for (const value of [() => ({ok:false}), async () => ({ok:false}), async () => false, async () => { throw Error("fixture refused"); }, async () => {}]) {
    let panel = "super-kanban";
    const sidebar = {mounted:{getSnapshot:() => "source"}, openTab:value, openResource:value};
    const { host } = fixture({ layout:{panelInfo:{getSnapshot:()=>({activePanelId:panel})}, selectPanel:v=>{panel=v;}},
      uiWorkspace:{openSession(){panel=null;}}, sidebarRight:sidebar,
      sidebarRightTabs:{get:()=>({}),register(){}} });
    const expected = await Promise.resolve().then(value).then(v => v !== false && v?.ok !== false, () => false);
    assert.equal(await host.openSide("source","page"), expected, "side pane dispatch");
    assert.equal(panel, expected ? null : "super-kanban", "restore the originating board only after a real refusal");
    assert.equal(await host.openTerminal("source"), expected, "terminal dispatch");
    assert.equal(await host.openResource("source","report.md"), expected, "resource dispatch");
  }
});

test("late successful sidebar receipts never claim the newly selected session", async () => {
  for (const kind of ["side","terminal","resource"]) {
    const gate = Promise.withResolvers();
    let panel = null, mounted = "A";
    const sidebar = {mounted:{getSnapshot:()=>mounted},openTab:()=>gate.promise,openResource:()=>gate.promise};
    const { host } = fixture({layout:{panelInfo:{getSnapshot:()=>({activePanelId:panel})}},
      sidebarRight:sidebar,sidebarRightTabs:{get:()=>({}),register(){}}});
    const opening = kind === "side" ? host.openSide("A") : kind === "terminal" ? host.openTerminal("A") : host.openResource("A","notes.md");
    mounted = "B"; gate.resolve();
    assert.notEqual(await opening, true, kind);
    assert.equal(panel,null); assert.equal(mounted,"B");
  }
});
