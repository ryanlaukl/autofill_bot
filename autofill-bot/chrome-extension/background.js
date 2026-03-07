// Autofill-bot background service worker
// Reliable two-phase (pre + post) execution with navigation detection.

/** Wait for tabId to reach status=complete.
 *  Checks current state first so it never misses an already-loaded tab. */
function waitForTabComplete(tabId, timeoutMs) {
  timeoutMs = timeoutMs || 60000;
  return new Promise(function(resolve) {
    var done = false;
    var tid = setTimeout(function() { settle(null); }, timeoutMs);

    function settle(url) {
      if (done) return;
      done = true;
      clearTimeout(tid);
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve(url);
    }

    function onUpd(id, change, tab) {
      if (id !== tabId) return;
      if (change.status === 'complete') settle(tab && tab.url);
    }
    chrome.tabs.onUpdated.addListener(onUpd);

    // Check immediately in case tab is already complete
    setTimeout(function() {
      if (done) return;
      chrome.tabs.get(tabId, function(tab) {
        if (chrome.runtime.lastError || done) return;
        if (tab && tab.status === 'complete') settle(tab.url);
      });
    }, 300);
  });
}

/** Wait for tabId to navigate away from fromUrl and then reach complete. */
function waitForNavigation(tabId, fromUrl, timeoutMs) {
  timeoutMs = timeoutMs || 90000;
  return new Promise(function(resolve) {
    var done = false;
    var urlLeft = false;
    var tid = setTimeout(function() { settle({ timedOut: true }); }, timeoutMs);

    function settle(result) {
      if (done) return;
      done = true;
      clearTimeout(tid);
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve(result);
    }

    function onUpd(id, change, tab) {
      if (done || id !== tabId) return;
      var url = tab && tab.url;
      if (url && url !== fromUrl) urlLeft = true;
      if (change.status === 'loading' && url && url !== fromUrl) urlLeft = true;
      if (urlLeft && change.status === 'complete') settle({ url: url });
    }
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}

/** Send actions to a tab.
 *  Tries chrome.tabs.sendMessage first; on any error falls back to
 *  scripting.executeScript -> window.postMessage (which the content
 *  script's window-message listener will pick up). */
function injectActions(tabId, actions, caseId) {
  return new Promise(function(resolve) {
    var settled = false;

    function viaScript() {
      if (settled) return;
      settled = true;
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        func: function(acts, id) {
          window.postMessage({
            source: 'autofill-bot-controller',
            command: 'fill',
            actions: acts,
            caseId: id
          }, '*');
        },
        args: [actions, caseId]
      }, function() {
        var err = chrome.runtime.lastError;
        if (err) console.warn('[bg] executeScript failed for', caseId, err.message);
        resolve({ ok: !err, via: 'executeScript', err: err && err.message });
      });
    }

    try {
      chrome.tabs.sendMessage(
        tabId,
        { action: 'fill', fields: actions, caseId: caseId },
        function(resp) {
          if (settled) return;
          var err = chrome.runtime.lastError;
          if (err) {
            console.warn('[bg] sendMessage failed for', caseId, ':', err.message, '— fallback to executeScript');
            viaScript();
          } else {
            settled = true;
            resolve(resp || { ok: true, via: 'sendMessage' });
          }
        }
      );
    } catch(e) {
      viaScript();
    }
  });
}

chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  if (!msg) return false;

  // Legacy: fill active tab
  if (msg.command === 'fillFields') {
    chrome.tabs.query({ active: true, currentWindow: true }, function(tabs) {
      if (!tabs || !tabs.length) { sendResponse({ ok: false, reason: 'no-active-tab' }); return; }
      injectActions(tabs[0].id, msg.actions || msg.fields || [], msg.caseId || 'fillFields')
        .then(function(r) { sendResponse({ ok: true, response: r }); });
    });
    return true;
  }

  // Main: run a config (open tab, pre-actions, wait nav, post-actions)
  if (msg.command === 'runConfig') {
    (function() {
      var pages = Array.isArray(msg.config) ? msg.config : [];
      var keepOpen = !!msg.keepOpen;
      var results = [];
      console.log('[bg] runConfig', pages.length, 'page(s)');

      var chain = Promise.resolve();
      pages.forEach(function(pageCfg) {
        chain = chain.then(function() {
          var name = pageCfg.name || pageCfg.url || 'page';
          var preFields  = pageCfg.preActions  || pageCfg.actions || [];
          var postFields = pageCfg.postActions || [];
          var tabId;
          var initialUrl;

          console.log('[bg] Opening', name);
          return new Promise(function(res) { chrome.tabs.create({ url: pageCfg.url, active: true }, res); })
          .then(function(tab) {
            tabId = tab.id;
            return waitForTabComplete(tabId, 60000);
          })
          .then(function(url) {
            initialUrl = url;
            console.log('[bg]', name, 'loaded at', initialUrl);
            return injectActions(tabId, preFields, name + '-pre');
          })
          .then(function(preResult) {
            console.log('[bg]', name, 'pre-actions sent:', JSON.stringify(preResult));
            if (!postFields.length) return { pre: preResult, post: null };
            console.log('[bg]', name, 'waiting for navigation from', initialUrl);
            return waitForNavigation(tabId, initialUrl, 90000)
            .then(function(navResult) {
              console.log('[bg]', name, 'navigation:', JSON.stringify(navResult));
              if (navResult.timedOut) {
                console.warn('[bg]', name, 'nav timed out, skipping post-actions');
                return { pre: preResult, post: { ok: false, reason: 'nav-timeout' } };
              }
              // Small settle wait for new page content script
              return new Promise(function(r) { setTimeout(r, 1000); })
              .then(function() { return injectActions(tabId, postFields, name + '-post'); })
              .then(function(postResult) {
                console.log('[bg]', name, 'post-actions sent:', JSON.stringify(postResult));
                return { pre: preResult, post: postResult };
              });
            });
          })
          .then(function(r) {
            results.push({ page: name, pre: r.pre, post: r.post });
            if (!keepOpen && tabId) { try { chrome.tabs.remove(tabId); } catch(e) {} }
          })
          .catch(function(e) {
            console.error('[bg] Error for', name, e.message);
            results.push({ page: name, error: e.message });
          });
        });
      });

      chain.then(function() {
        console.log('[bg] runConfig complete');
        sendResponse({ ok: true, cases: results });
      });
    })();
    return true;
  }

  return false;
});
