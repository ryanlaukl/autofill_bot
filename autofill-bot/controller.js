const { chromium } = require('playwright');

// Controller: launches persistent Chromium with the extension loaded, opens each URL, and asks the content script to run actions.
// It listens for the extension's completion signal via console messages prefixed with [AUTOFILL_RESULT].

const EXTENSION_PATH = require('path').resolve(__dirname, 'chrome-extension');
const USER_DATA_DIR = require('path').resolve(__dirname, `.profile-run-${Date.now()}`);

// Load a named config from the extension's configs folder and run it in two phases:
// 1) preActions: all steps before the first `choose_option`
// 2) postActions: the `choose_option` and everything after (may run on a navigated page)
const fs = require('fs');
const path = require('path');
const CONFIG_DIR = path.resolve(__dirname, 'chrome-extension', 'configs');

// Target case file (without extension) to run. Change to run different case.
const TARGET = process.argv[2] || 'sunrise-seto-single';

function loadConfig(name) {
  const file = path.join(CONFIG_DIR, `${name}.json`);
  if (!fs.existsSync(file)) throw new Error('config not found: ' + file);
  const txt = fs.readFileSync(file, 'utf8');
  return JSON.parse(txt);
}

(async () => {
  console.log('Launching Chromium with extension:', EXTENSION_PATH);
  const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`
    ]
  });

  const page = await context.newPage();
  // forward page console to node stdout for easier debugging
  page.on('console', msg => {
    try { console.log('[PAGE]', msg.type(), msg.text()); } catch (e) {}
  });

  // Helper to wait for the content script completion log for a specific caseId
  // Increased default timeout to allow slow network/site responses
  async function waitForCompletion(caseId, timeout = 120000) {
    return new Promise((resolve, reject) => {
      const onConsole = (msg) => {
        try {
          const text = msg.text();
          if (!text) return;
          if (text.startsWith('[AUTOFILL_RESULT]')) {
            const json = text.replace('[AUTOFILL_RESULT]', '').trim();
            let payload = null;
            try { payload = JSON.parse(json); } catch (e) { return; }
            if (payload && payload.caseId === caseId) {
              context.off('console', onConsole);
              resolve(payload.results);
            }
          }
        } catch (e) { /* ignore */ }
      };
      // listen on both context and specific page
      context.on('console', onConsole);
      page.on('console', onConsole);
      const t = setTimeout(() => {
        context.off('console', onConsole);
        try { page.off('console', onConsole); } catch (e) {}
        reject(new Error('timeout waiting for autofill result for ' + caseId));
      }, timeout);
      // ensure cleanup on resolve/reject
      const cleanup = () => { clearTimeout(t); context.off('console', onConsole); try { page.off('console', onConsole); } catch (e) {} };
      const origResolve = resolve;
      resolve = (v) => { cleanup(); origResolve(v); };
      const origReject = reject;
      reject = (e) => { cleanup(); origReject(e); };
    });
  }

  // Load target config and split actions
  try {
    const cfg = loadConfig(TARGET);
    console.log('Running config', cfg.name, 'from', cfg.url);
    await page.goto(cfg.url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});

    // Inject a page-side listener that logs window.postMessage events so the controller can observe them.
    await page.evaluate(() => {
      if (window.__autofill_controller_hooked) return;
      window.__autofill_controller_hooked = true;
      window.addEventListener('message', (ev) => {
        try {
          const msg = ev && ev.data;
          if (!msg) return;
          if (msg.source === 'autofill-bot' || msg.source === 'autofill-bot-controller') {
            console.log('[AUTOFILL_RESULT]', JSON.stringify(msg));
          }
        } catch (e) {}
      });
    });

    let pre = [];
    let post = [];
    if (cfg.preActions || cfg.postActions) {
      pre = cfg.preActions || [];
      post = cfg.postActions || [];
    } else {
      const idx = (cfg.actions || []).findIndex(a => a && (a.action === 'choose_option' || a.action === 'choose-option' || a.action === 'chooseOption'));
      pre = idx === -1 ? (cfg.actions || []) : cfg.actions.slice(0, idx);
      post = idx === -1 ? [] : cfg.actions.slice(idx);
    }

    // send pre-actions
    const preId = cfg.name + '-pre';
    console.log('Posting pre-actions', preId);
    await page.evaluate((msg) => window.postMessage(msg, '*'), { source: 'autofill-bot-controller', command: 'fill', actions: pre, caseId: preId });
    try {
      const r = await waitForCompletion(preId, 60000);
      console.log('Pre-actions completed', preId, JSON.stringify(r, null, 2));
    } catch (e) {
      console.error('Pre-actions timeout', e.message);
    }

    // Wait for potential navigation and for the page to settle before running post-actions
    try {
      await page.waitForLoadState('networkidle', { timeout: 60000 });
    } catch (e) {
      // ignore if no navigation happened; continue to post-actions
    }

    // Re-inject the page-side listener after any navigation so the controller
    // can observe completion messages from the content script on the new page.
    await page.evaluate(() => {
      try {
        if (window.__autofill_controller_hooked) return;
        window.__autofill_controller_hooked = true;
        window.addEventListener('message', (ev) => {
          try {
            const msg = ev && ev.data;
            if (!msg) return;
            if (msg.source === 'autofill-bot' || msg.source === 'autofill-bot-controller') {
              console.log('[AUTOFILL_RESULT]', JSON.stringify(msg));
            }
          } catch (e) {}
        });
      } catch (e) {}
    });

    // send post-actions (choose_option and rest)
    if (post.length) {
      const postId = cfg.name + '-post';
      console.log('Posting post-actions', postId);
      await page.evaluate((msg) => window.postMessage(msg, '*'), { source: 'autofill-bot-controller', command: 'fill', actions: post, caseId: postId });
      try {
        const r2 = await waitForCompletion(postId, 30000);
        console.log('Post-actions completed', postId, JSON.stringify(r2, null, 2));
      } catch (e) {
        console.error('Post-actions timeout', e.message);
      }
    }
    console.log('Config run complete');
  } catch (err) {
    console.error('Failed to run config', TARGET, err.message);
  }
  console.log('All cases processed. Leaving browser open for inspection.');
})();
