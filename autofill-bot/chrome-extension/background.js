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

            // If the config provides an `actionList`, treat it as a sequence of
            // grouped actions that should be executed when each group's `when`
            // condition (urlIncludes / selector / title) is satisfied.
            if (Array.isArray(pageCfg.actionList) && pageCfg.actionList.length) {
              // helper: execute a waiting function inside the tab to observe
              // selector/url/title conditions and resolve when matched.
              function waitForGroupCondition(tabId, group, timeoutMs) {
                timeoutMs = timeoutMs || 60000;
                try {
                  return new Promise(function(resolve) {
                    chrome.scripting.executeScript({
                      target: { tabId: tabId },
                      func: function(when, pageTitlePrefix, tms) {
                        return new Promise(function(res) {
                          try {
                            var start = Date.now();
                            function checkNow() {
                              try {
                                if (when && when.urlIncludes) {
                                  if ((location.href || '').toLowerCase().indexOf(String(when.urlIncludes || '').toLowerCase()) !== -1) return res({ ok: true, why: 'url' });
                                }
                                if (when && when.selector) {
                                  try { if (document.querySelector(when.selector)) return res({ ok: true, why: 'selector' }); } catch(e) {}
                                }
                                if (pageTitlePrefix) {
                                  try { if ((document.title || '').indexOf(pageTitlePrefix) === 0) return res({ ok: true, why: 'title' }); } catch(e) {}
                                }
                                if (Date.now() - start > (tms || 60000)) return res({ ok: false, reason: 'timeout' });
                              } catch (e) {}
                              setTimeout(checkNow, 250);
                            }
                            checkNow();
                          } catch (err) { res({ ok: false, reason: String(err) }); }
                        });
                      },
                      args: [group.when || {}, group.pageTitlePrefix || group.title || (group.when && group.when.pageTitlePrefix) || '', timeoutMs]
                    }, function(results) {
                      try {
                        if (!results || !results.length) return resolve({ ok: false, reason: 'no-result' });
                        resolve(results[0] && results[0].result ? results[0].result : { ok: false, reason: 'no-result' });
                      } catch (e) { resolve({ ok: false, reason: String(e) }); }
                    });
                  });
                } catch (e) {
                  return Promise.resolve({ ok: false, reason: 'exec-failed' });
                }
              }

              // iterate groups sequentially
              var seq = Promise.resolve();
              pageCfg.actionList.forEach(function(group, idx) {
                seq = seq.then(function() {
                  var timeout = (group && group.when && group.when.timeout) ? group.when.timeout : 60000;
                  // Wait for the tab to finish any in-progress navigation before checking
                  // the group condition. Without this, executeScript can fail while the tab
                  // is mid-navigation and the condition resolves immediately with ok:false,
                  // causing the next group's actions to be injected before the content
                  // script on the new page is ready (message gets lost).
                  console.log('[bg] waiting for tab to stabilise, group', name, idx);
                  return waitForTabComplete(tabId, 30000)
                  .then(function() {
                    console.log('[bg] waiting for group', name, idx);
                    return waitForGroupCondition(tabId, group, timeout);
                  })
                  .then(function(condRes) {
                    console.log('[bg] group.condition', name, idx, condRes);
                    var actionsToSend = (group && Array.isArray(group.actions) && group.actions.length) ? [group] : [];
                    if (!actionsToSend.length) return { ok: false, reason: 'no-actions' };
                    console.log('[bg] injecting group', name, idx);
                    return injectActions(tabId, actionsToSend, name + '-g' + idx)
                    .then(function(injRes) {
                      console.log('[bg] group.injected', name, idx, injRes);
                      return new Promise(function(r) { setTimeout(r, 500); }).then(function() { return injRes; });
                    });
                  })
                  .catch(function(e) {
                    console.warn('[bg] group.error', name, idx, String(e));
                    return { ok: false, error: String(e) };
                  });
                });
              });

              return seq.then(function() { return { ok: true, mode: 'groups' }; });
            }

            // Legacy fallback: if no actionList provided, send flat actions array
            var actions = pageCfg.actions || [];
            return injectActions(tabId, actions, name + '-actions');
          })
          .then(function(res) {
            results.push({ page: name, result: res });
            if (!keepOpen && tabId) { try { chrome.tabs.remove(tabId); } catch(e) {} }
          })
          .catch(function(e) {
            console.error('[bg] Error for', name, e && e.message ? e.message : e);
            results.push({ page: name, error: e && e.message ? e.message : String(e) });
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
