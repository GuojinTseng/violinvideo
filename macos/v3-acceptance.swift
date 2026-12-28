// Standalone, test-only native WebKit harness. No production App code or
// storage keys are used. Run via run-v3-acceptance.sh with 18311 running.
import AppKit
import WebKit

enum TestError: Error, CustomStringConvertible {
    case failed(String)
    var description: String { if case let .failed(s) = self { return s }; return "test failure" }
}

@MainActor final class TestWindow: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let window: NSWindow
    let web: WKWebView
    private var waiting: CheckedContinuation<Void, Error>?
    private var downloadWaiting: CheckedContinuation<URL, Error>?
    private var downloadDestination: URL?
    var fixtureSelection: URL?
    var openPanelCalls = 0
    var confirmCalls = 0
    var confirmDecision = false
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
        web.uiDelegate = self
        window.orderFront(nil)
    }
    func load(_ path: String) async throws {
        guard ["/score-v3", "/score-v3/storage-test", "/score-v3/render-test", "/score-v3/proof-test"].contains(path) else {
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
        if url?.scheme == "blob", downloadWaiting != nil {
            log("WKWebView backup navigation: blob; download requested=\(action.shouldPerformDownload)")
            decisionHandler(action.shouldPerformDownload ? .download : .allow)
            return
        }
        let allowed = url?.scheme == "http" && url?.host == "127.0.0.1" && url?.port == 18311 &&
            ["/score-v3", "/score-v3/storage-test", "/score-v3/render-test", "/score-v3/proof-test"].contains(url?.path ?? "")
        decisionHandler(allowed ? .allow : .cancel)
        if !allowed { finish(TestError.failed("Navigation outside test pages blocked")) }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(nil) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(TestError.failed("Web content process terminated")) }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction,
                 didBecome download: WKDownload) { log("WKWebView backup became action download"); download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse,
                 didBecome download: WKDownload) { log("WKWebView backup became response download"); download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard downloadWaiting != nil, suggestedFilename == "score-original-backup.json" else {
            completionHandler(nil)
            finishDownload(TestError.failed("Unexpected download destination request"))
            return
        }
        let path = FileManager.default.temporaryDirectory.appendingPathComponent("xianjian-v3-s04-\(UUID().uuidString.lowercased()).json")
        downloadDestination = path
        completionHandler(path)
    }
    func downloadDidFinish(_ download: WKDownload) {
        guard let path = downloadDestination else { finishDownload(TestError.failed("Download had no destination")); return }
        finishDownload(nil, path: path)
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        finishDownload(error)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        openPanelCalls += 1
        let local = frame.isMainFrame && frame.securityOrigin.protocol == "http" &&
            frame.securityOrigin.host == "127.0.0.1" && frame.securityOrigin.port == 18311
        completionHandler(local ? fixtureSelection.map { [$0] } : nil)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        confirmCalls += 1
        let local = frame.isMainFrame && frame.securityOrigin.protocol == "http" &&
            frame.securityOrigin.host == "127.0.0.1" && frame.securityOrigin.port == 18311
        completionHandler(local && confirmDecision)
    }
    func downloadBackup() async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            downloadWaiting = continuation
            downloadDestination = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
                self.finishDownload(TestError.failed("Backup download timed out"))
            }
            web.evaluateJavaScript("document.getElementById('backup').click()") { _, error in
                if let error { self.finishDownload(error) }
            }
        }
    }
    private func finishDownload(_ error: Error?, path: URL? = nil) {
        guard let continuation = downloadWaiting else { return }
        downloadWaiting = nil
        if let error { continuation.resume(throwing: error) }
        else if let path { continuation.resume(returning: path) }
        else { continuation.resume(throwing: TestError.failed("Download missing result")) }
    }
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
        try require(checks.count == 11, "Unexpected storage check count")
        log("WKWebView storage: PASS (11 checks)")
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

// Exercise the visible proof controls in a real WKWebView. SVG clicks are
// dispatched at computed screen positions; this is still an automated UI
// check, not a human usability observation or a hardware pointer test.
@MainActor func runProofPage(_ w: TestWindow) async throws {
    try await w.load("/score-v3/proof-test")
    let result = try await w.js(#"""
      const assert=(ok,message)=>{if(!ok)throw Error(message);};
      let step='load';
      const wait=async(check,message)=>{
        const end=Date.now()+10000;
        while(Date.now()<end){if(check())return;await new Promise(done=>setTimeout(done,25));}
        throw Error(step+': '+message+'; status='+document.getElementById('panel-status')?.textContent+
          '; panel='+document.getElementById('panel-title')?.textContent);
      };
      await wait(()=>typeof document.getElementById('run-novice')?.onclick==='function','Proof module unavailable');
      const button=(label,root=document)=>[...root.querySelectorAll('button')].find(x=>x.textContent.trim()===label);
      const click=label=>{const b=button(label);assert(b&&!b.disabled,'Button unavailable: '+label);b.click();};
      const scoreClick=(element,dx=0,dy=0)=>{
        assert(element,'Score target missing');
        const r=element.getBoundingClientRect();
        const target=document.getElementById('score');
        target.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:(r.left+r.right)/2+dx,clientY:(r.top+r.bottom)/2+dy}));
      };
      const apply=async()=>{
        click('预览');await wait(()=>!document.getElementById('apply').disabled,'Preview not ready');
        click('应用');await wait(()=>document.getElementById('panel-status').textContent.includes('已写入隔离测试库'),'Save not confirmed');
      };
      click('加载操作练习样本');
      await wait(()=>!document.getElementById('content').hidden&&document.querySelectorAll('#score .score-note-head').length===3,'Exercise did not load');
      step='review preview';document.getElementById('review').click();
      const accept=button('符合原谱',document.getElementById('findings'));
      assert(accept,'Review exception action missing');accept.click();
      await wait(()=>!document.getElementById('apply').disabled&&!document.getElementById('preview-actions').hidden,'Review preview actions hidden');
      click('取消');await wait(()=>document.getElementById('panel-status').textContent.includes('已取消'),'Review preview did not cancel');
      document.getElementById('review').click();
      const originalIds=[...document.querySelectorAll('#score .score-note-head')].map(x=>x.dataset.head);
      step='add head';scoreClick(document.querySelector('#score .score-note-head'));
      assert(document.getElementById('panel-title').textContent.includes('符头'),'Head selection failed');
      click('添加同时音');
      assert(document.getElementById('form').textContent.includes('请选择音名'),'New note reused a hidden pitch default');
      click('预览');assert(document.getElementById('panel-status').textContent.includes('请先选择音名'),'Missing pitch was accepted');
      click('C');
      assert(button('C',document.getElementById('form')).getAttribute('aria-pressed')==='true','Selected pitch is not marked');
      const octave=document.querySelector('#form input[type=number]');octave.value='5';octave.dispatchEvent(new Event('input',{bubbles:true}));
      assert(document.getElementById('form').textContent.includes('C5'),'Pitch hint did not update');
      click('预览');await wait(()=>!document.getElementById('apply').disabled,'Add head preview missing');
      click('删除此音');
      assert(document.getElementById('panel-status').textContent.includes('先应用或取消'),'Pending preview was silently replaced');
      click('应用');await wait(()=>document.getElementById('panel-status').textContent.includes('已写入隔离测试库')&&
        document.getElementById('panel-title').textContent==='未选中'&&document.querySelectorAll('#score .score-note-head').length===4,'Head not added');
      const added=[...document.querySelectorAll('#score .score-note-head')].map(x=>x.dataset.head).find(id=>!originalIds.includes(id));
      assert(added,'New head ID missing');
      step='delete head';scoreClick(document.querySelector('#score [data-head="'+added+'"]'));
      click('删除此音');await apply();
      assert(document.querySelectorAll('#score .score-note-head').length===3,'Head not removed');
      step='add rest';const second=document.querySelectorAll('#score .score-note-head')[1];
      scoreClick(second,12,-20);
      assert(document.getElementById('hit').textContent.includes('1/4'),'Blank insertion location wrong');
      click('声部 2');click('添加休止符');click('八分音符');await apply();
      assert(document.querySelectorAll('#score svg rect').length>=1,'Rest not rendered');
      step='change key';scoreClick(document.querySelector('#score .score-key'));
      assert(document.getElementById('panel-title').textContent==='调号','Key selection failed');
      click('修改当前值');
      assert(button('G / e（1♯）',document.getElementById('form')).getAttribute('aria-pressed')==='true','Current key is not selected');
      click('D / b（2♯）');await apply();
      assert(document.querySelectorAll('#score .score-key').length===2,'Key change not rendered');
      step='split measure';const bar=document.querySelector('#score .score-barline');scoreClick(bar);
      assert(document.getElementById('panel-title').textContent==='小节线','Barline selection failed');
      click('拆分本小节');
      assert(document.getElementById('form').textContent.includes('中点 · 1/2'),'Explicit split choices missing');
      click('中点 · 1/2');await apply();
      assert(document.getElementById('measure-label').textContent.includes('/ 2'),'Measure split missing');
      const before=document.querySelector('#score svg').viewBox.baseVal.width;
      click('＋');
      assert(document.querySelector('#score svg').viewBox.baseVal.width>before,'Zoom did not enlarge');
      scoreClick(document.querySelector('#score .score-note-head'));
      assert(document.getElementById('panel-title').textContent.includes('符头'),'Zoomed hit failed');
      const measureInput=document.getElementById('measure-number');
      const jump=document.getElementById('measure-jump');
      const savedMeasure=()=>JSON.parse(sessionStorage.getItem('xianjian.score.v3.test.proof.current')).measureId;
      const firstMeasure=savedMeasure();
      measureInput.value='3';jump.requestSubmit();
      assert(savedMeasure()===firstMeasure,'Invalid measure jump moved the view');
      measureInput.value='2';jump.requestSubmit();
      assert(savedMeasure()!==firstMeasure&&document.getElementById('status').textContent==='已跳到第 2 个小节。',
        'Direct measure jump failed');
      return {status:'five-actions-saved',measureId:savedMeasure(),errors:window.__v3AcceptanceErrors??[]};
      """#)
    try require(result["status"] as? String == "five-actions-saved", "Proof action sequence failed")
    try require((result["errors"] as? [String] ?? []).isEmpty,"Proof page reported script errors")
    try await w.load("/score-v3/proof-test")
    let reopened = try await w.js(#"""
      const end=Date.now()+10000;
      while(typeof document.getElementById('reopen')?.onclick!=='function'&&Date.now()<end)
        await new Promise(done=>setTimeout(done,25));
      if(document.getElementById('reopen').disabled)throw Error('No test draft to reopen');
      document.getElementById('reopen').click();
      while(!document.getElementById('measure-label').textContent.includes('/ 2')&&Date.now()<end)
        await new Promise(done=>setTimeout(done,25));
      const undo=document.getElementById('undo'),redo=document.getElementById('redo');
      const status=document.getElementById('status'),measure=document.getElementById('measure-label');
      const view=JSON.parse(sessionStorage.getItem('xianjian.score.v3.test.proof.current'));
      if(view.measureId!==measureId||document.getElementById('measure-number').value!=='2')
        throw Error('Reopen did not restore the selected measure');
      const step=async(button,receipt,barCount)=>{
        if(button.disabled)throw Error('History control unavailable: '+button.id);
        button.click();
        const deadline=Date.now()+10000;
        while(status.textContent!==receipt&&Date.now()<deadline)
          await new Promise(done=>setTimeout(done,25));
        if(status.textContent!==receipt||!measure.textContent.endsWith('/ '+barCount))
          throw Error('History did not restore expected measure count: '+status.textContent);
      };
      await step(undo,'已撤销并保存。',1);
      await step(redo,'已重做并保存。',2);
      return {status:document.getElementById('status').textContent,bars:document.getElementById('measure-label').textContent};
      """#,args:["measureId":result["measureId"] as? String ?? ""])
    try require((reopened["bars"] as? String ?? "").contains("/ 2"),"Proof draft did not reopen")
    log("WKWebView proof controls: PASS (five edits, preview guard, zoom, measure jump and history after reload)")
    // Navigate away to close the page-owned connection, then remove only the
    // UUID-named proof database created by this test in this WebView session.
    try await w.load("/score-v3/storage-test")
    let cleaned = try await w.js(#"""
      const saved=JSON.parse(sessionStorage.getItem('xianjian.score.v3.test.proof.current')??'null');
      if(!saved?.name||!/^xianjian\.score\.v3\.test\.proof\.[0-9a-f-]{36}$/.test(saved.name)||
         !/^s65-[0-9a-f-]{36}$/.test(saved.docId))throw Error('Unexpected proof database identity');
      await new Promise((resolve,reject)=>{
        const r=indexedDB.deleteDatabase(saved.name);
        r.onsuccess=resolve;r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('Proof database cleanup blocked'));
      });
      sessionStorage.removeItem('xianjian.score.v3.test.proof.current');
      return {status:'deleted'};
      """#)
    try require(cleaned["status"] as? String == "deleted","Proof database cleanup failed")
}

// An ephemeral WebKit store holds only the public fixed fixture. The preview
// must leave its V2 localStorage string untouched across view and backup.
@MainActor func runLegacyPreviewPage(_ w: TestWindow) async throws {
    try await w.load("/score-v3")
    let fixture = try String(contentsOfFile: "docs/score-v3/fixtures/old-autosave.json", encoding: .utf8)
    let result = try await w.js(#"""
      const assert=(ok,message)=>{if(!ok)throw Error(message);};
      const end=Date.now()+10000;
      while(typeof document.getElementById('legacy')?.onclick!=='function'&&Date.now()<end)
        await new Promise(done=>setTimeout(done,25));
      assert(typeof document.getElementById('legacy').onclick==='function','Preview module unavailable');
      const raw=fixture,key='xianjian.score.draft.v2';
      assert(localStorage.getItem(key)===null,'Ephemeral store was not empty');
      localStorage.setItem(key,raw);
      const before=localStorage.getItem(key);
      document.getElementById('legacy').click();
      assert(document.getElementById('status').textContent.includes('来源：本浏览器 '+location.origin),'Browser origin not shown');
      assert(document.getElementById('measure').value==='2','Saved cursor not restored');
      document.getElementById('prev').click();
      assert(document.getElementById('measure').value==='1','Previous bar failed');
      document.getElementById('next').click();
      assert(document.getElementById('measure').value==='2','Next bar failed');
      assert(localStorage.getItem(key)===before,'Viewing modified old draft');
      let backup=null;
      const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
      try {
        URL.createObjectURL=blob=>{backup=blob;return 'blob:test';};
        HTMLAnchorElement.prototype.click=function(){assert(this.download==='score-original-backup.json','Wrong backup filename');};
        document.getElementById('backup').click();
      } finally {URL.createObjectURL=create;HTMLAnchorElement.prototype.click=click;}
      assert(backup instanceof Blob && await backup.text()===before,'Backup bytes differ from stored draft');
      assert(localStorage.getItem(key)===before,'Backup modified old draft');
      const input=document.getElementById('file');
      const file=new File([raw],'fixed-copy.json',{type:'application/json'});
      const transfer=new DataTransfer();transfer.items.add(file);input.files=transfer.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
      while(!document.getElementById('status').textContent.includes('来源：所选文件')&&Date.now()<end)
        await new Promise(done=>setTimeout(done,25));
      assert(document.getElementById('status').textContent.includes('fixed-copy.json'),'File source not shown');
      assert(document.getElementById('measure').value==='2','File copy did not reopen');
      assert(localStorage.getItem(key)===before,'File open modified old draft');
      assert((window.__v3AcceptanceErrors??[]).length===0,'Preview script errors');
      const requests=[];
      const originalFetch=window.fetch;
      window.fetch=(...args)=>{requests.push(String(args[0]));return Promise.reject(Error('Test blocked a server request'));};
      try {
        const {openScore}=await import('/score.js');
        openScore();
        const panel=document.querySelector('.score-window');
        assert(panel&&!panel.querySelector('.score-work').hidden,'Old editor did not restore');
        assert(panel.querySelector('.score-measure').value==='2','Old editor cursor not restored');
        assert(localStorage.getItem(key)===before&&requests.length===0,'Restoring old editor saved the draft');
        panel.querySelector('.score-prev').click();
        assert(panel.querySelector('.score-measure').value==='1','Old editor navigation failed');
        panel.querySelector('.score-next').click();
        assert(panel.querySelector('.score-measure').value==='2','Old editor navigation failed');
        assert(localStorage.getItem(key)===before&&requests.length===0,'Old editor navigation saved the draft');
        panel.querySelector('.score-review-next').click();
        const edited=JSON.parse(localStorage.getItem(key));
        assert(edited.data.reviewedMeasures.includes(2),'Confirmation was not saved');
        assert(edited.measure===3,'Confirmed next bar was not saved');
        while(requests.length<1&&Date.now()<end)
          await new Promise(done=>setTimeout(done,25));
        assert(requests.length===1,'Confirmation did not attempt one explicit book save');
        const confirmBefore=window.confirm;
        try {
          window.confirm=()=>true;
          const chooser=panel.querySelector('.score-import');
          const copy=new File([JSON.stringify(JSON.parse(raw).data)],'reimport.json',{type:'application/json'});
          const files=new DataTransfer();files.items.add(copy);chooser.files=files.files;
          chooser.dispatchEvent(new Event('change',{bubbles:true}));
          while(requests.length<2&&Date.now()<end)
            await new Promise(done=>setTimeout(done,25));
          const imported=JSON.parse(localStorage.getItem(key));
          assert(requests.length===2,'Import did not attempt one explicit book save');
          assert(imported.measure===1&&imported.data.reviewedMeasures.length===1,'Imported copy was not saved');
        } finally {window.confirm=confirmBefore;}
        panel.querySelector('.tuner-heading button').click();
      } finally {window.fetch=originalFetch;}
      localStorage.removeItem(key);
      return {status:'preview-and-old-editor',bytes:new TextEncoder().encode(before).length};
      """#, args:["fixture":fixture])
    try require(result["status"] as? String == "preview-and-old-editor", "Legacy preview or old editor failed")
    log("WKWebView legacy preview/editor: PASS (origin, backup bytes, file copy, read/navigation unchanged, edit and import saved)")
}

@MainActor func runRealDownload(_ w: TestWindow) async throws {
    try await w.load("/score-v3")
    let fixture = try String(contentsOfFile: "docs/score-v3/fixtures/old-autosave.json", encoding: .utf8)
    let ready = try await w.js(#"""
      const end=Date.now()+10000;
      while(typeof document.getElementById('legacy')?.onclick!=='function'&&Date.now()<end)
        await new Promise(done=>setTimeout(done,25));
      if(typeof document.getElementById('legacy')?.onclick!=='function')throw Error('Preview unavailable');
      if(localStorage.getItem('xianjian.score.draft.v2')!==null)throw Error('Ephemeral store not empty');
      localStorage.setItem('xianjian.score.draft.v2',fixture);
      document.getElementById('legacy').click();
      if(document.getElementById('backup').disabled)throw Error('Backup unavailable');
      return {status:'ready'};
      """#, args:["fixture":fixture])
    try require(ready["status"] as? String == "ready", "Backup page not ready")
    let path = try await w.downloadBackup()
    defer { try? FileManager.default.removeItem(at: path) }
    try require(try Data(contentsOf: path) == Data(fixture.utf8), "Saved download differs from original fixture")
    let reopened = TestWindow("弦间 V3 · 独立文件重开", store:.nonPersistent())
    reopened.confirmDecision = true
    try await runNativePanels(reopened, selectedFile: path)
    withExtendedLifetime(reopened) {}
    let after = try await w.js(#"""
      const key='xianjian.score.draft.v2';
      const same=localStorage.getItem(key)===fixture;
      localStorage.removeItem(key);
      return {same};
      """#, args:["fixture":fixture])
    try require(after["same"] as? Bool == true, "Download modified old draft")
    log("WKWebView real download: PASS (saved bytes match and isolated file reopens)")
}

@MainActor func runNativePanels(_ w: TestWindow, selectedFile: URL? = nil) async throws {
    w.fixtureSelection = selectedFile ?? URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        .appendingPathComponent("docs/score-v3/fixtures/old-autosave.json")
    let filename = w.fixtureSelection!.lastPathComponent
    try await w.load("/score-v3")
    let result = try await w.js(#"""
      const end=Date.now()+10000;
      while(typeof document.getElementById('file')?.onchange!=='function'&&Date.now()<end)
        await new Promise(done=>setTimeout(done,25));
      if(typeof document.getElementById('file')?.onchange!=='function')throw Error('File input unavailable');
      if(localStorage.getItem('xianjian.score.draft.v2')!==null)throw Error('Isolated store not empty');
      document.getElementById('file').click();
      while(!document.getElementById('status').textContent.includes('来源：所选文件')&&Date.now()<end)
        await new Promise(done=>setTimeout(done,25));
      if(!document.getElementById('status').textContent.includes(filename))throw Error('Native file selection failed');
      if(document.getElementById('measure').value!=='2')throw Error('Chosen file did not reopen');
      if(localStorage.getItem('xianjian.score.draft.v2')!==null)throw Error('File open wrote old draft');
      const accepted=confirm('隔离测试：替换草稿？');
      return {status:'panel-hooks',accepted,errors:window.__v3AcceptanceErrors??[]};
      """#, args:["filename":filename])
    try require(result["status"] as? String == "panel-hooks" && result["accepted"] as? Bool == true,
                "Native panel callbacks failed")
    try require(w.openPanelCalls == 1 && w.confirmCalls == 1, "Native panel callbacks were not reached")
    try require((result["errors"] as? [String] ?? []).isEmpty, "Native panel page reported script errors")
    log("WKWebView panel hooks: PASS (test file selection and confirm delegate)")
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
        guard UUID(uuidString: uuid) != nil, ["normal","proof","download","panels","interrupt","recover","history-interrupt","history-recover"].contains(mode) else {
            log("Invalid test mode or UUID"); exit(2)
        }
        let db = "xianjian.score.v3.test.native-" + uuid.lowercased()
        let store = WKWebsiteDataStore.default()
        // Fail closed on a hung native load/transaction; keep the test DB for diagnosis.
        DispatchQueue.main.asyncAfter(deadline: .now() + 100) { log("FAIL: native acceptance timed out; test database \(db)"); exit(1) }
        Task { @MainActor in
            let a = TestWindow("弦间 V3 · 独立验收 A", store: store)
            do {
                if mode == "proof" {
                    try await runProofPage(a)
                    log("PROOF ACCEPTANCE PASS")
                    exit(0)
                }
                if mode == "download" {
                    let isolated = TestWindow("弦间 V3 · 原始副本下载", store:.nonPersistent())
                    try await runRealDownload(isolated)
                    withExtendedLifetime(isolated) {}
                    log("DOWNLOAD ACCEPTANCE PASS")
                    exit(0)
                }
                if mode == "panels" {
                    let isolated = TestWindow("弦间 V3 · 原生面板回调", store:.nonPersistent())
                    isolated.confirmDecision = true
                    try await runNativePanels(isolated)
                    withExtendedLifetime(isolated) {}
                    log("PANEL CALLBACK ACCEPTANCE PASS")
                    exit(0)
                }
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
                    try await runPage(a,kind:"render")
                    try await runProofPage(a)
                    let preview = TestWindow("弦间 V3 · 旧稿隔离预览", store:.nonPersistent())
                    try await runLegacyPreviewPage(preview)
                    let downloaded = TestWindow("弦间 V3 · 原始副本下载", store:.nonPersistent())
                    try await runRealDownload(downloaded)
                    let panels = TestWindow("弦间 V3 · 原生面板回调", store:.nonPersistent())
                    panels.confirmDecision = true
                    try await runNativePanels(panels)
                    withExtendedLifetime(panels) {}
                    withExtendedLifetime(downloaded) {}
                    withExtendedLifetime(preview) {}
                    withExtendedLifetime(b) {}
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
