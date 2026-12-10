import AppKit
import WebKit

// Invoked by document-import.py with its isolated loopback origin and synthetic PDF.
final class ImportProbe: NSObject, WKNavigationDelegate {
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        let script = """
        await import('./ui.mjs');
        const imageMode = document.querySelector('#imageMode');
        imageMode.value = 'ocr';
        imageMode.dispatchEvent(new Event('change', {bubbles:true}));
        const input = document.querySelector('#textFile');
        const report = document.querySelector('#report');
        const status = document.querySelector('#fileStatus');
        const done = new Promise((resolve, reject) => {
            report.addEventListener('documentimported', e => resolve(e.detail.summary), {once:true});
            new MutationObserver(() => {
                if (status.textContent.includes('保留')) reject(Error(status.textContent));
            }).observe(status, {childList:true, subtree:true});
        });
        const data = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([data], 'synthetic.pdf', {type:'application/pdf'}));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', {bubbles:true}));
        const summary = await done;
        if (!summary.includes('文字层＋OCR') || !report.value.includes('SCANNED SAMPLE 429')) return false;
        const pdf = report.value;
        const image = new File([Uint8Array.from(atob(png), c=>c.charCodeAt(0))], '截图', {type:'image/png'});
        function paste(target, text) {
            const dt = new DataTransfer();
            dt.items.add(image);
            if (text) dt.setData('text/plain', text);
            const e = new Event('paste', {bubbles:true, cancelable:true});
            Object.defineProperty(e, 'clipboardData', {value:dt});
            target.dispatchEvent(e);
            return e.defaultPrevented;
        }

        const names = [];
        const complete = new Promise(resolve => report.addEventListener('documentimported', e => {
            names.push(e.detail.name);
            if (names.length === 3) resolve();
        }));
        if (!paste(report, '正文') || !paste(report.form, '')) return false;
        await complete;
        if (!report.value.startsWith(pdf) || names.join(',') !== '粘贴正文.txt,截图.png,截图.png' || !report.value.includes('正文')) return false;
        const buttons = document.querySelectorAll('#previewList button');
        if (buttons.length !== 2) return false;
        buttons[0].click();
        await document.querySelector('#previewImage').decode();
        if (!document.querySelector('#previewDialog').open) return false;
        document.querySelector('#closePreview').click();
        document.querySelector('#clearPreviews').click();
        return document.querySelector('#imagePreviews').hidden && !document.querySelector('#previewDialog').open;
        """
        view.callAsyncJavaScript(script, arguments: ["encoded": encoded, "png": png], in: nil, in: .page) { result in
            switch result {
            case .success(let value) where value as? Bool == true:
                print("PASS installed WebKit integrated page, mixed PDF, same-origin POST, paste priority, ordered image imports and preview")
                exit(0)
            default:
                print("FAIL WebKit document import: \(result)")
                exit(1)
            }
        }
    }
}

guard CommandLine.arguments.count == 3, let url = URL(string: CommandLine.arguments[1]),
      url.scheme == "http", url.host == "127.0.0.1" else { exit(2) }
let encoded = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2])).base64EncodedString()
let png = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]).deletingLastPathComponent().appendingPathComponent("scan.png")).base64EncodedString()
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
let probe = ImportProbe()
view.navigationDelegate = probe
view.load(URLRequest(url: url))
DispatchQueue.main.asyncAfter(deadline: .now() + 135) { print("FAIL WebKit import timed out"); exit(1) }
app.run()
