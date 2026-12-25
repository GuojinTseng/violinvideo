// Standalone, test-only native WebKit harness. No production App code or
// storage keys are used. Run via run-v3-acceptance.sh with 18311 running.
import AppKit
import WebKit

enum TestError: Error, CustomStringConvertible {
    case failed(String)
    var description: String { if case let .failed(s) = self { return s }; return "test failure" }
}

@MainActor final class TestWindow: NSObject, WKNavigationDelegate {
    let window: NSWindow
    let web: WKWebView
    private var waiting: CheckedContinuation<Void, Error>?
    private let origin = "http://127.0.0.1:18311"
    init(_ title: String, store: WKWebsiteDataStore) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.applicationNameForUserAgent = "XianjianV3Acceptance/1.0"
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        // Capture script-load and runtime diagnostics before the module graph
        // starts evaluating. These are test-only pages on the isolated port.
        config.userContentController.addUserScript(WKUserScript(source: """
            window.__v3AcceptanceErrors = [];
            window.addEventListener('error', e => {
              const t=e.target;
              window.__v3AcceptanceErrors.push(e.message || (t?.src ? 'Script load failure: '+t.src : 'Resource error'));
            }, true);
            window.addEventListener('unhandledrejection', e => {
              window.__v3AcceptanceErrors.push(String(e.reason));
            });
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1060, height: 780),
                          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        super.init()
        window.title = title
        window.contentView = web
        window.center()
        web.navigationDelegate = self
        window.orderFront(nil)
    }
    func load(_ path: String) async throws {
        guard path == "/score-v3/storage-test" || path == "/score-v3/render-test" else {
            throw TestError.failed("Unexpected test path")
        }
        try await withCheckedThrowingContinuation { c in
            waiting = c
            var req = URLRequest(url: URL(string: origin + path)!)
            req.timeoutInterval = 15
            web.load(req)
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let allowed = url?.scheme == "http" && url?.host == "127.0.0.1" && url?.port == 18311 &&
            ["/score-v3/storage-test", "/score-v3/render-test"].contains(url?.path ?? "")
        decisionHandler(allowed ? .allow : .cancel)
        if !allowed { finish(TestError.failed("Navigation outside test pages blocked")) }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(nil) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(TestError.failed("Web content process terminated")) }
    private func finish(_ error: Error?) {
        guard let c = waiting else { return }
        waiting = nil
        if let error { c.resume(throwing: error) } else { c.resume() }
    }
    func js(_ source: String, args: [String: Any] = [:]) async throws -> [String: Any] {
        let result = try await web.callAsyncJavaScript(source, arguments: args, in: nil, contentWorld: .page)
        guard let record = result as? [String: Any] else { throw TestError.failed("Unexpected test result") }
        return record
    }
}

@MainActor func require(_ value: Bool, _ message: String) throws {
    if !value { throw TestError.failed(message) }
}
func log(_ text: String) { print(text); fflush(stdout) }

@MainActor func runPage(_ w: TestWindow, kind: String) async throws {
    try await w.load(kind == "storage" ? "/score-v3/storage-test" : "/score-v3/render-test")
    let result = try await w.js("""
        const button=document.getElementById('run'),status=document.getElementById('status');
        const diagnostics=()=>JSON.stringify({url:location.href,title:document.title,readyState:document.readyState,
          errors:window.__v3AcceptanceErrors??[],moduleScripts:[...document.querySelectorAll('script[type="module"]')].map(s=>s.src)});
        if(!button||!status)throw Error('Test page controls missing: '+diagnostics());
        // didFinish can precede completion of module evaluation in native
        // WebKit. Wait for the actual readiness condition, not a fixed delay.
        const deadline=Date.now()+10000;
        while(typeof button.onclick!=='function'&&Date.now()<deadline)
          await new Promise(resolve=>setTimeout(resolve,100));
        let initMode='normal';
        if(typeof button.onclick!=='function'){
          const scripts=[...document.querySelectorAll('script[type="module"]')];
          if(scripts.length!==1)throw Error('Expected one test module: '+diagnostics());
          const expected=location.pathname==='/score-v3/storage-test'?'/score-v3/storage/storage-test.js':'/score-v3/render-test.js';
          const url=new URL(scripts[0].src);
          if(url.origin!==location.origin||url.pathname!==expected)throw Error('Unexpected test module: '+diagnostics());
          // If WebKit delayed the declarative module, import the exact known
          // module once. A failed graph now surfaces the original exception.
          try{await import(url.href);}
          catch(e){throw Error('Test module import failed: '+String(e)+'; '+diagnostics());}
          if(typeof button.onclick!=='function')throw Error('Module imported but handler missing: '+diagnostics());
          initMode='explicit-module-import';
        }
        button.click();
        await new Promise((resolve,reject)=>{
          const timeout=setTimeout(()=>{observer.disconnect();reject(Error('Test page timeout'));},90000);
          const check=()=>{if(!button.disabled){clearTimeout(timeout);observer.disconnect();resolve();}};
          const observer=new MutationObserver(check);
          observer.observe(button,{attributes:true});check();
        });
        return {status:status.textContent,summary:document.getElementById('summary')?.textContent??"",
          checks:[...document.querySelectorAll('#checks li')].map(x=>x.textContent),
          userAgent:navigator.userAgent,initMode,diagnostics:diagnostics()};
        """)
    let status = result["status"] as? String ?? ""
    log("WKWebView \(kind) initialization: " + (result["initMode"] as? String ?? "unknown"))
    if result["initMode"] as? String != "normal" {
        log("NOTE: explicit module import was necessary; declarative initialization not verified.")
        log(result["diagnostics"] as? String ?? "")
    }
    if kind == "storage" {
        try require(status.hasPrefix("真机存储检查全部通过"), status)
        let checks = result["checks"] as? [String] ?? []
        try require(checks.count == 10, "Unexpected storage check count")
        log("WKWebView storage: PASS (10 checks)")
        for item in checks { log("  " + item) }
        log("WebKit user agent: " + (result["userAgent"] as? String ?? "unknown"))
    } else {
        try require(status.hasPrefix("只读渲染对照已生成"), status)
        let bars = try await w.js("""
          const rows=[];
          for(let i=1;i<=6;i++){
            const fields=[...document.querySelectorAll('#rows tr')].map(x=>x.lastElementChild.textContent);
            const a=document.querySelectorAll('#before .score-svg-note').length,b=document.querySelectorAll('#after .score-svg-note').length;
            const sameView=document.querySelector('#before svg')?.getAttribute('viewBox')===document.querySelector('#after svg')?.getAttribute('viewBox');
            rows.push({bar:Number(document.getElementById('measure').value),a,b,matching:fields.filter(x=>x==='一致').length,sameView});
            if(i<6)document.getElementById('next').click();
          }
          return {rows,summary:document.getElementById('summary').textContent};
          """)
        let rows = bars["rows"] as? [[String: Any]] ?? []
        let counts = [10,7,9,7,6,5]
        try require(rows.count == counts.count, "Unexpected render bar count")
        for (i,row) in rows.enumerated() {
            try require((row["bar"] as? Int)==i+1 && (row["a"] as? Int)==counts[i] &&
                        (row["b"] as? Int)==counts[i] && (row["matching"] as? Int)==counts[i] &&
                        (row["sameView"] as? Bool)==true, "Render difference in bar \(i+1)")
        }
        log("WKWebView render: PASS (6 bars, 44/44 heads, matching viewBox)")
        log(bars["summary"] as? String ?? "")
    }
}

// Each probe uses a randomly named test DB and a copy of the fixed fixture.
// Only this harness's own name can be deleted; no enumeration or legacy key access.
let probe = #"""
    const assert=(condition,message)=>{if(!condition)throw Error(message);};
    assert(/^xianjian\.score\.v3\.test\.native-[0-9a-f-]{36}$/.test(db),'Invalid test DB name');
    const {migrateLegacy}=await import(new URL('/score-v3/adapters/legacy-migration.js',location.origin).href);
    const {openTestRepository}=await import(new URL('/score-v3/storage/repository.js',location.origin).href);
    const [schemaResponse,fixtureResponse]=await Promise.all([fetch('/score-v3/schema.json'),fetch('/score-v3/test-fixture.json')]);
    assert(schemaResponse.ok&&fixtureResponse.ok,'Test fixture unavailable');
    const schema=await schemaResponse.json(),fixture=await migrateLegacy(new Uint8Array(await fixtureResponse.arrayBuffer()),schema);
    assert(fixture.status==='ready'&&fixture.report.counts.mappedHeads===44,'Migration failed');
    const id=fixture.document.id,repo=await openTestRepository(db,schema);
    try{
      const latest=await repo.openLatest(id);
      if(phase==='seed'){
        assert(latest.status==='missing','Expected new test DB');
        assert((await repo.stageSnapshot(fixture.document,fixture.assets,{commandId:'initial'})).status==='staged','Initial stage failed');
        assert((await repo.publishStage(id,'initial')).status==='committed','Initial publish failed');
        return {status:'seeded'};
      }
      if(phase==='history-commit'||phase==='history-recover'){
        const {openEditSession}=await import(new URL('/score-v3/commands/session.js',location.origin).href);
        const session=await openEditSession(repo,schema,id);
        if(phase==='history-commit'){
          assert(latest.status==='ready'&&latest.revision===0,'Expected original history base');
          const headId=Object.keys(latest.document.score.heads)[0],h=latest.document.score.heads[headId];
          const request={commandId:'process-history-edit',expectedRevision:latest.revision,expectedDigest:latest.digest,
            command:{kind:'changePitch',headId,pitch:{step:h.step,octave:h.octave,alter:h.alter===0?1:0}}};
          assert((await session.prepare(request)).status==='prepared','History prepare failed');
          assert((await session.commit(request.commandId)).status==='committed','History commit failed');
          return {status:'history-committed'};
        }
        assert(latest.status==='ready'&&latest.revision===1&&session.historyInfo().undo===1,'Process history not reconstructed');
        assert((await session.undo({commandId:'process-history-undo',expectedRevision:latest.revision,expectedDigest:latest.digest})).status==='committed','Process reopened undo failed');
        const restored=await repo.openLatest(id);
        assert(JSON.stringify(restored.document.score)===JSON.stringify(fixture.document.score),'Process undo score mismatch');
        assert((await session.redo({commandId:'process-history-redo',expectedRevision:restored.revision,expectedDigest:restored.digest})).status==='committed','Process reopened redo failed');
        assert(JSON.stringify((await repo.openLatest(id)).document.score)===JSON.stringify(latest.document.score),'Process redo score mismatch');
        return {status:'history-recovered'};
      }
      if(phase==='stage'){
        assert(latest.status==='ready'&&latest.revision===0,'Expected base revision');
        const d=structuredClone(latest.document);d.revision=1;
        d.score.measures[d.score.measureOrder[0]].label=command;
        const staged=await repo.stageSnapshot(d,new Map(),{expectedRevision:0,expectedDigest:latest.digest,commandId:command});
        assert(staged.status==='staged',staged.message??'stage failed');return {status:staged.status};
      }
      if(phase==='publish'){
        const result=await repo.publishStage(id,command);
        return {status:result.status,message:result.message??''};
      }
      if(phase==='check'){
        const stages=await repo.listStages();
        assert(latest.status==='ready'&&latest.revision===1&&stages.length===1,'Race result invalid');
        assert((await repo.loadRevision(id,0)).status==='ready','Previous revision missing');
        return {status:'checked',loser:stages[0].commandId};
      }
      if(phase==='recover'){
        const stages=await repo.listStages();
        assert(latest.status==='ready'&&latest.revision===0&&stages.length===1&&stages[0].commandId==='interrupted','Interrupted stage not restored');
        assert((await repo.publishStage(id,'interrupted')).status==='committed','Resume publish failed');
        assert((await repo.openLatest(id)).revision===1,'Wrong restored revision');
        return {status:'recovered'};
      }
      throw Error('Unknown probe phase');
    } finally { repo.close(); }
    """#
@MainActor func perform(_ window: TestWindow, db: String, phase: String, command: String = "") async throws -> [String: Any] {
    try await window.js(probe, args:["db":db,"phase":phase,"command":command])
}
@MainActor func cleanup(_ window: TestWindow, db: String) async throws {
    let result = try await window.js(#"""
      if(!/^xianjian\.score\.v3\.test\.native-[0-9a-f-]{36}$/.test(db))throw Error('Invalid test DB name');
      await new Promise((resolve,reject)=>{const r=indexedDB.deleteDatabase(db);r.onsuccess=()=>resolve();r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('Test cleanup blocked'));});
      return {status:'deleted'};
      """#,args:["db":db])
    try require(result["status"] as? String == "deleted","Cleanup failed")
}

@main struct Acceptance {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let args = CommandLine.arguments
        let mode = args.count > 1 ? args[1] : "normal"
        let uuid = args.count > 2 ? args[2] : UUID().uuidString.lowercased()
        guard UUID(uuidString: uuid) != nil, ["normal","interrupt","recover","history-interrupt","history-recover"].contains(mode) else {
            log("Invalid test mode or UUID"); exit(2)
        }
        let db = "xianjian.score.v3.test.native-" + uuid.lowercased()
        let store = WKWebsiteDataStore.default()
        // Fail closed on a hung native load/transaction; keep the test DB for diagnosis.
        DispatchQueue.main.asyncAfter(deadline: .now() + 100) { log("FAIL: native acceptance timed out; test database \(db)"); exit(1) }
        Task { @MainActor in
            let a = TestWindow("弦间 V3 · 独立验收 A", store: store)
            do {
                if mode == "normal" {
                    try await runPage(a, kind:"storage")
                    let b = TestWindow("弦间 V3 · 独立验收 B", store:store)
                    try await b.load("/score-v3/storage-test")
                    _ = try await perform(a,db:db,phase:"seed")
                    async let stageA = perform(a,db:db,phase:"stage",command:"window-A")
                    async let stageB = perform(b,db:db,phase:"stage",command:"window-B")
                    _ = try await (stageA,stageB)
                    async let commitA = perform(a,db:db,phase:"publish",command:"window-A")
                    async let commitB = perform(b,db:db,phase:"publish",command:"window-B")
                    let commits = try await (commitA,commitB)
                    let statuses = [commits.0["status"] as? String ?? "",commits.1["status"] as? String ?? ""].sorted()
                    try require(statuses == ["committed","conflict"],"Independent WebViews did not serialize: \(statuses)")
                    _ = try await perform(b,db:db,phase:"check")
                    try await cleanup(b,db:db)
                    log("WKWebView cross-window race: PASS (one commit, one conflict, stage retained)")
                    b.window.close()
                    try await runPage(a,kind:"render")
                    log("NATIVE ACCEPTANCE PASS")
                    exit(0)
                }
                try await a.load("/score-v3/storage-test")
                if mode == "interrupt" {
                    _ = try await perform(a,db:db,phase:"seed")
                    _ = try await perform(a,db:db,phase:"stage",command:"interrupted")
                    log("INTERRUPTION READY: committed base + staged revision; forcibly exiting test process only")
                    _exit(86) // No normal AppKit/WKWebView teardown.
                }
                if mode == "history-interrupt" {
                    _ = try await perform(a,db:db,phase:"seed")
                    _ = try await perform(a,db:db,phase:"history-commit")
                    log("HISTORY INTERRUPTION READY: journal + snapshot committed; forcibly exiting test process only")
                    _exit(86)
                }
                if mode == "history-recover" {
                    _ = try await perform(a,db:db,phase:"history-recover")
                    try await cleanup(a,db:db)
                    log("PROCESS REOPEN EDIT HISTORY PASS")
                    exit(0)
                }
                _ = try await perform(a,db:db,phase:"recover")
                try await cleanup(a,db:db)
                log("PROCESS REOPEN RECOVERY PASS")
                exit(0)
            } catch {
                log("FAIL: \(error) [test database \(db)]")
                exit(1)
            }
        }
        app.run()
    }
}
