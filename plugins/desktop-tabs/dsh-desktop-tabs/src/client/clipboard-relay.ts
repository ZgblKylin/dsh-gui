/**
 * Remote-page clipboard write fallback shared by both remote view layers.
 *
 * The leased `<webview>` guest session denies every permission, so a remote
 * session's `navigator.clipboard.writeText()` is rejected there
 * (`clipboard-sanitized-write` is checked against the deny-all session handler in
 * `deepseek-harness/apps/desktop/src/browser-guests.ts`). The native tab view
 * grants that permission for its loaded origin, but Chromium also rejects the
 * async write when it cannot confirm the document is focused, and a page outside
 * a secure context has no Clipboard API at all. Controls that only call the async
 * API — the account sign-in dialog copies its authorize link that way — report a
 * failed copy in each case.
 *
 * The plugin cannot reach the guest's session (a main-process concept), so — like
 * the notification relay (notify-relay.ts) — it patches at the page level: a shim
 * injected into the page gives `navigator.clipboard.writeText` the
 * `document.execCommand('copy')` fallback (a user-gesture selection copy that the
 * session permission handler does not gate), and installs a write-only Clipboard
 * object when the page has none. The promise contract is kept: the shim resolves
 * when either path succeeds and rejects when both fail.
 */
import type { RemoteWebview } from './webview-host.ts'

/**
 * Script injected into a remote guest at document-ready. Installs a marker
 * (`window.__dshClipboardWriteRelay`) and makes `navigator.clipboard.writeText`
 * work: with a native async write it is attempted first and a rejection falls
 * back to `document.execCommand('copy')` over a hidden textarea holding the same
 * text; without one (insecure context or a stripped Clipboard object) the
 * execCommand path is installed directly. Nothing else on the page is touched,
 * including `readText`. Re-injection on a later navigation is a no-op.
 */
export const CLIPBOARD_SHIM_SOURCE = `(function initClipboardWriteRelay() {
  if (window.__dshClipboardWriteRelay) return;
  var nav = window.navigator;
  if (!nav) return;
  window.__dshClipboardWriteRelay = true;

  function copyViaExec(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  function execWrite(text) {
    return new Promise(function (resolve, reject) {
      if (copyViaExec(text)) resolve();
      else reject(new Error('clipboard write failed'));
    });
  }

  var nativeWriteText = nav.clipboard && typeof nav.clipboard.writeText === 'function'
    ? nav.clipboard.writeText.bind(nav.clipboard)
    : null;
  if (nativeWriteText === null) {
    try {
      if (nav.clipboard) nav.clipboard.writeText = execWrite;
      else Object.defineProperty(nav, 'clipboard', { configurable: true, value: { writeText: execWrite } });
    } catch (e) {}
    return;
  }

  var shim = function (text) {
    return Promise.resolve()
      .then(function () { return nativeWriteText(text); })
      .catch(function () {
        if (!copyViaExec(text)) throw new Error('clipboard write failed');
      });
  };
  try { nav.clipboard.writeText = shim; } catch (e) {}
}())`

/** Install the clipboard write fallback into a shown guest. */
export function installClipboardShim(webview: RemoteWebview): Promise<void> {
  return webview.executeJavaScript(CLIPBOARD_SHIM_SOURCE, false).then(() => undefined)
}
