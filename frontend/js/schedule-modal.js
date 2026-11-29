/* ============================================================
   schedule-modal.js  -  Shared "See Schedule" experience
   Dr. Jaspal Singh Website  -  jaspalsingh.in

   Self-serve paper/answer-sheet download+upload for paid learners.
   Extracted from profile.js (2026-07-18) so both the /my-programs/
   page and the "premium" logged-in view of each program page can
   open the same modal without duplicating this logic.

   Requires learner-auth.js to be loaded first (uses window.LearnerAuth
   for the auth token).

   Exposes: window.ScheduleModal.open(slug, programName)
   ============================================================ */

(function () {
  'use strict';

  /* Learner name/email tiled over each rendered page. Big PDFs are
     streamed without a burned-in stamp (backend utils/pdfWatermark.js,
     to keep the server from running out of memory), so this keeps every
     page visibly marked either way. */
  function drawViewerWatermark(canvas) {
    var u = {};
    try { u = JSON.parse(localStorage.getItem('jaspal_learner') || '{}') || {}; } catch (e) { u = {}; }
    var text = [u.name, u.email].filter(Boolean).join(' · ');
    if (!text) return;
    var ctx = canvas.getContext('2d');
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = '#8c1a1a';
    ctx.font = 'bold ' + Math.round(canvas.width / 45) + 'px Arial, sans-serif';
    var step = ctx.measureText(text).width + 80;
    ctx.rotate(-Math.PI / 6);
    for (var y = -canvas.height; y < canvas.height * 2; y += Math.round(canvas.width / 6)) {
      for (var x = -canvas.width; x < canvas.width * 2; x += step) ctx.fillText(text, x, y);
    }
    ctx.restore();
  }

  var API_BASE = (function () {
    var h = window.location.hostname;
    return (h === 'localhost' || h === '127.0.0.1') ? 'http://localhost:5000' : 'https://jaspalsingh.onrender.com';
  })();

  function authFetch(path, opts) {
    var token = window.LearnerAuth ? window.LearnerAuth.getToken() : null;
    var isFormData = (opts || {}).body instanceof FormData;
    var headers = Object.assign(isFormData ? {} : { 'Content-Type': 'application/json' }, (opts || {}).headers || {});
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(API_BASE + path, Object.assign({}, opts || {}, { headers: headers }))
      .then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) { var err = new Error(data.error || 'Request failed (' + res.status + ')'); err.status = res.status; throw err; }
          return data;
        });
      });
  }

  /* Answer-sheet upload. Tries the direct-to-R2 path first (presigned PUT,
     the file never passes through the 512 MB backend), and falls back to
     the multipart upload through the backend if the direct PUT can't be
     made - e.g. R2 CORS not set up, or an older backend without the
     upload-url route (404). Errors the learner must act on (window
     closed, file too large) are shown as-is, never retried. */
  function uploadAnswerSheet(slug, testId, file) {
    var base = '/api/schedule/' + encodeURIComponent(slug) + '/tests/' + testId;
    function viaBackend() {
      var fd = new FormData();
      fd.append('photo', file);
      return authFetch(base + '/submit-omr', { method: 'POST', body: fd });
    }
    var contentType = file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : 'image/jpeg');
    return authFetch(base + '/upload-url', {
      method: 'POST',
      body: JSON.stringify({ filename: file.name, content_type: contentType, size: file.size }),
    }).then(function (signed) {
      return fetch(signed.url, { method: 'PUT', headers: { 'Content-Type': contentType }, body: file })
        .then(function (res) { if (!res.ok) throw new Error('direct upload ' + res.status); },
              function (e) { throw new Error('direct upload blocked'); })
        .then(function () {
          return authFetch(base + '/confirm-upload', { method: 'POST', body: JSON.stringify({ key: signed.key }) });
        }, function () { return viaBackend(); });
    }, function (err) {
      if (err.status === 404 || !err.status) return viaBackend();
      throw err;
    });
  }

  /* Same auth/token handling as authFetch, but resolves a Blob for binary
     responses (the watermarked PDF) instead of parsing JSON. Only parses
     JSON on the error path, to surface the same {error} messages. */
  function authFetchBlob(path) {
    var token = window.LearnerAuth ? window.LearnerAuth.getToken() : null;
    var headers = token ? { 'Authorization': 'Bearer ' + token } : {};
    return fetch(API_BASE + path, { headers: headers }).then(function (res) {
      if (!res.ok) {
        return res.json().then(function (data) { throw new Error(data.error || 'Request failed (' + res.status + ')'); },
          function () { throw new Error('Request failed (' + res.status + ')'); });
      }
      return res.blob();
    });
  }

  /* Lazy-loads PDF.js (classic UMD build, cdnjs - already CSP-allowlisted
     for Font Awesome) only when a learner actually opens a material, so
     pages/programs without materials never pay for it. Cached so repeat
     opens in the same page session don't re-load.

     Pinned to 3.11.174, NOT the current 6.x release - 6.3.289 crashed for
     some learners with "n.toHex is not a function": its worker computes
     document fingerprints via a bare Uint8Array.prototype.toHex() call
     (no fallback), a very recently added JS engine method that older
     Android WebView/Chrome builds don't have yet. 3.11.174 has no such
     call anywhere in its bundle (only a self-contained toHexDigit()
     helper) and was pdf.js's long-standing, broadly-compatible release
     for years - the safer choice for a learner base on a wide mix of
     devices. */
  var PDFJS_VERSION = '3.11.174';
  var pdfjsLoadPromise = null;
  function ensurePdfJs() {
    if (!pdfjsLoadPromise) {
      pdfjsLoadPromise = new Promise(function (resolve, reject) {
        if (window.pdfjsLib) return resolve(window.pdfjsLib);
        var script = document.createElement('script');
        script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/' + PDFJS_VERSION + '/pdf.min.js';
        script.onload = function () {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/' + PDFJS_VERSION + '/pdf.worker.min.js';
          resolve(window.pdfjsLib);
        };
        script.onerror = function () { reject(new Error('Could not load the PDF viewer. Check your connection and try again.')); };
        document.head.appendChild(script);
      });
    }
    return pdfjsLoadPromise;
  }

  function esc(s) {
    return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  var scheduleState = { slug: null, name: null, tests: [], categories: [], category: null, materials: [] };

  /* शौर्य Batch subject-track labels for the Study Materials list - matches
     backend/routes/programs.js's BM_TRACK_LABEL. */
  var TRACK_LABEL = { 'technical-degree': 'Technical - Degree', 'technical-diploma': 'Technical - Diploma', 'non-technical': 'Non-Technical',
    'practice-degree': 'Practice Batch - Degree', 'practice-diploma': 'Practice Batch - Diploma' };

  /* Combo programs (RSSB Degree/Diploma, ESE Civil/General Studies) bundle
     two tracks under one program_slug - matches backend/routes/learner-
     schedule.js and the same labels in frontend/admin/js/admin.js. */
  var CATEGORY_LABELS = {
    'degree': 'Degree', 'diploma': 'Diploma',
    'civil': 'Civil (Paper 2)', 'general-studies': 'General Studies (Paper 1)',
  };
  function categoryLabel(cat) {
    return CATEGORY_LABELS[cat] || cat.replace(/-/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function ensureScheduleModal() {
    if (document.getElementById('scheduleModalOverlay')) return;
    var overlay = document.createElement('div');
    overlay.id = 'scheduleModalOverlay';
    overlay.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(26,26,46,.55);z-index:9999;align-items:flex-start;justify-content:center;padding:40px 16px;overflow-y:auto;';
    overlay.innerHTML =
      '<div style="background:#fff;border-radius:14px;max-width:640px;width:100%;padding:24px;position:relative;">' +
        '<button id="scheduleModalClose" style="position:absolute;top:14px;right:16px;background:none;border:none;font-size:22px;cursor:pointer;color:#6b6b8a;">&times;</button>' +
        '<h3 id="scheduleModalHeading" style="margin:0 0 16px;color:#1A1A2E;font-size:19px;"></h3>' +
        '<div id="scheduleModalBody"></div>' +
      '</div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) closeScheduleModal(); });
    document.getElementById('scheduleModalClose').addEventListener('click', closeScheduleModal);
  }
  function closeScheduleModal() {
    var overlay = document.getElementById('scheduleModalOverlay');
    if (overlay) overlay.style.display = 'none';
  }

  function showModalFor(slug, name) {
    ensureScheduleModal();
    scheduleState.slug = slug; scheduleState.name = name; scheduleState.category = null; scheduleState.materials = [];
    document.getElementById('scheduleModalHeading').textContent = name;
    document.getElementById('scheduleModalOverlay').style.display = 'flex';
  }

  /* Dashboard entry point: jump straight to one test's detail (upload /
     result) instead of making the learner find it in the list again. */
  function openTest(slug, name, category, testId) {
    showModalFor(slug, name);
    loadScheduleForCategory(category || null, function () {
      var test = scheduleState.tests.filter(function (t) { return String(t.id) === String(testId); })[0];
      if (!test) { renderScheduleList(); return; }
      renderScheduleDetail(test);
      if (test.result) renderResultArea(test);
    });
    loadMaterials(slug);
  }

  function openMaterials(slug, name) {
    showModalFor(slug, name);
    document.getElementById('scheduleModalBody').innerHTML = '<p class="profile-empty">Loading study materials…</p>';
    authFetch('/api/schedule/' + encodeURIComponent(slug) + '/materials').then(function (data) {
      scheduleState.materials = data.materials || [];
      renderMaterialsList();
    }).catch(function (err) {
      document.getElementById('scheduleModalBody').innerHTML = '<p class="profile-empty">' + esc(err.message || 'Could not load study materials.') + '</p>';
    });
  }

  function loadMaterials(slug) {
    authFetch('/api/schedule/' + encodeURIComponent(slug) + '/materials').then(function (data) {
      scheduleState.materials = data.materials || [];
      var btn = document.getElementById('scheduleMaterialsBtn');
      if (btn && scheduleState.materials.length) btn.style.display = 'inline-block';
    }).catch(function () { /* silently no-op - materials are additive, not required */ });
  }

  function openScheduleModal(slug, name) {
    showModalFor(slug, name);
    loadScheduleForCategory(null);
    // Fetched separately (empty array for every non-शौर्य-Batch program) so
    // it never blocks or breaks the existing test-schedule flow while
    // waiting on it - the "Study Materials" button just doesn't appear
    // until this resolves for programs that have any.
    loadMaterials(slug);
  }

  function loadScheduleForCategory(category, afterLoad) {
    var bodyEl = document.getElementById('scheduleModalBody');
    bodyEl.innerHTML = '<p class="profile-empty">Loading schedule…</p>';
    var path = '/api/schedule/' + encodeURIComponent(scheduleState.slug) + (category ? '?category=' + encodeURIComponent(category) : '');
    authFetch(path).then(function (data) {
      scheduleState.categories = data.categories || [];
      scheduleState.tests = data.tests || [];
      scheduleState.category = category;
      if (afterLoad) {
        afterLoad();
      } else if (scheduleState.categories.length && !category) {
        renderTrackPicker();
      } else {
        renderScheduleList();
      }
    }).catch(function (err) {
      bodyEl.innerHTML = '<p class="profile-empty">' + esc(err.message || 'Could not load schedule.') + '</p>';
    });
  }

  function renderTrackPicker() {
    var bodyEl = document.getElementById('scheduleModalBody');
    bodyEl.innerHTML = '<p style="font-size:13px;color:#6b6b8a;margin-bottom:14px;">Which track are you enrolled in?</p>' +
      '<div style="display:flex;flex-direction:column;gap:10px;">' +
        scheduleState.categories.map(function (c) {
          return '<button data-track="' + esc(c) + '" style="background:#0F766E;color:#fff;border:none;border-radius:10px;padding:14px;font-size:14px;font-weight:700;cursor:pointer;">' + esc(categoryLabel(c)) + '</button>';
        }).join('') +
      '</div>';
    bodyEl.querySelectorAll('[data-track]').forEach(function (btn) {
      btn.addEventListener('click', function () { loadScheduleForCategory(btn.getAttribute('data-track')); });
    });
  }

  function materialsButtonHtml() {
    return '<button id="scheduleMaterialsBtn" style="display:' + (scheduleState.materials.length ? 'inline-block' : 'none') + ';background:#4338CA;color:#fff;border:none;border-radius:20px;padding:8px 18px;font-size:12.5px;font-weight:700;cursor:pointer;margin-bottom:14px;">' +
      '<i class="fas fa-book-open"></i> Study Materials (DPPs &amp; Formula Sheets)' +
    '</button>';
  }
  function wireMaterialsButton() {
    var btn = document.getElementById('scheduleMaterialsBtn');
    if (btn) btn.addEventListener('click', renderMaterialsList);
  }

  function renderMaterialsList() {
    var bodyEl = document.getElementById('scheduleModalBody');
    var byTrack = {};
    scheduleState.materials.forEach(function (m) {
      (byTrack[m.track] = byTrack[m.track] || []).push(m);
    });
    var sections = Object.keys(byTrack).map(function (track) {
      var items = byTrack[track].map(function (m) {
        return '<div style="display:flex;align-items:center;justify-content:space-between;border:1px solid #eee;border-radius:10px;padding:12px 16px;margin-bottom:8px;">' +
          '<div>' +
            '<div style="font-weight:700;color:#1A1A2E;font-size:13.5px;">' + esc(m.title) + '</div>' +
            '<div style="font-size:11.5px;color:#9999b0;">' + esc(m.kind === 'formula' ? 'Formula Sheet' : 'DPP') + (m.subject ? ' &middot; ' + esc(m.subject) : '') + '</div>' +
          '</div>' +
          '<button data-view-material="' + m.id + '" style="background:#0F766E;color:#fff;border:none;border-radius:20px;padding:7px 16px;font-size:12px;font-weight:700;cursor:pointer;"><i class="fas fa-eye"></i> View</button>' +
        '</div>';
      }).join('');
      return '<div style="margin-bottom:18px;"><div style="font-weight:800;color:#4338CA;font-size:12.5px;text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px;">' + esc(TRACK_LABEL[track] || track) + '</div>' + items + '</div>';
    }).join('');

    bodyEl.innerHTML = '<button id="scheduleBackBtn" style="background:none;border:none;color:#0F766E;font-weight:700;cursor:pointer;margin-bottom:14px;">&larr; Back to schedule</button>' +
      (sections || '<p class="profile-empty">No study materials uploaded yet - check back soon.</p>');
    document.getElementById('scheduleBackBtn').addEventListener('click', function () {
      if (!scheduleState.tests.length && !scheduleState.categories.length) { loadScheduleForCategory(null); return; }
      scheduleState.categories.length && !scheduleState.category ? renderTrackPicker() : renderScheduleList();
    });
    bodyEl.querySelectorAll('[data-view-material]').forEach(function (btn) {
      btn.addEventListener('click', function () { openMaterialViewer(btn.getAttribute('data-view-material')); });
    });
  }

  /* View-only in-page PDF viewer: fetches the watermarked bytes and
     renders them page-by-page onto <canvas> via PDF.js, rather than
     navigating to a URL or using an <iframe>/<embed> - that avoids the
     browser's native PDF viewer chrome (and its own Save/Print/Download
     buttons) entirely. Right-click is blocked inside it as a deterrent
     against casual sharing, not as real screenshot/leak protection -
     nothing running in a browser can prevent an OS-level screenshot. */
  var viewerState = { pdfDoc: null };

  function ensureViewerOverlay() {
    if (document.getElementById('pdfViewerOverlay')) return;
    var overlay = document.createElement('div');
    overlay.id = 'pdfViewerOverlay';
    overlay.style.cssText = 'display:none;position:fixed;inset:0;background:#1A1A2E;z-index:10000;flex-direction:column;';
    overlay.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:#fff;border-bottom:1px solid #eee;">' +
        '<span style="font-weight:700;color:#1A1A2E;font-size:13.5px;"><i class="fas fa-lock"></i> View only - downloading is disabled</span>' +
        '<button id="pdfViewerClose" style="background:none;border:none;font-size:22px;cursor:pointer;color:#6b6b8a;">&times;</button>' +
      '</div>' +
      '<div id="pdfViewerPages" style="flex:1;overflow:auto;padding:20px;display:flex;flex-direction:column;align-items:center;gap:14px;user-select:none;-webkit-user-select:none;"></div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('contextmenu', function (ev) { ev.preventDefault(); return false; });
    document.getElementById('pdfViewerClose').addEventListener('click', closeViewer);
  }

  function closeViewer() {
    var overlay = document.getElementById('pdfViewerOverlay');
    if (overlay) overlay.style.display = 'none';
    var pagesEl = document.getElementById('pdfViewerPages');
    if (pagesEl) pagesEl.innerHTML = '';
    if (viewerState.pdfDoc) { viewerState.pdfDoc.destroy(); viewerState.pdfDoc = null; }
  }

  function openMaterialViewer(materialId) {
    closeViewer();
    ensureViewerOverlay();
    var overlay = document.getElementById('pdfViewerOverlay');
    var pagesEl = document.getElementById('pdfViewerPages');
    overlay.style.display = 'flex';
    pagesEl.innerHTML = '<p style="color:#fff;">Loading…</p>';

    Promise.all([
      ensurePdfJs(),
      authFetchBlob('/api/schedule/' + encodeURIComponent(scheduleState.slug) + '/materials/' + encodeURIComponent(materialId) + '/view'),
    ]).then(function (results) {
      var pdfjsLib = results[0];
      var blob = results[1];
      // Pass raw bytes rather than a blob: object URL - pdf.js fetches the
      // `url` form from inside its worker thread, which the site's CSP
      // connect-src (no `blob:` entry) blocks; `data` skips that fetch
      // entirely since we already have the full file in memory.
      return blob.arrayBuffer().then(function (buf) {
        return pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
      });
    }).then(function (pdfDoc) {
      viewerState.pdfDoc = pdfDoc;
      pagesEl.innerHTML = '';
      var renderPage = function (pageNum) {
        if (pageNum > pdfDoc.numPages) return;
        pdfDoc.getPage(pageNum).then(function (page) {
          var viewport = page.getViewport({ scale: 1.3 });
          var canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.style.cssText = 'max-width:100%;box-shadow:0 2px 10px rgba(0,0,0,.3);';
          pagesEl.appendChild(canvas);
          page.render({ canvasContext: canvas.getContext('2d'), viewport: viewport }).promise.then(function () {
            drawViewerWatermark(canvas);
            renderPage(pageNum + 1);
          });
        });
      };
      renderPage(1);
    }).catch(function (err) {
      pagesEl.innerHTML = '<p style="color:#fff;">' + esc(err.message || 'Could not load this material.') + '</p>';
    });
  }

  function renderScheduleList() {
    var bodyEl = document.getElementById('scheduleModalBody');
    var tests = scheduleState.tests;
    var trackSwitcher = scheduleState.categories.length
      ? '<button id="scheduleTrackSwitch" style="background:none;border:none;color:#0F766E;font-weight:700;cursor:pointer;margin-bottom:10px;font-size:12.5px;">' + esc(categoryLabel(scheduleState.category)) + ' &middot; change track</button>'
      : '';
    bodyEl.innerHTML = trackSwitcher + '<div>' + materialsButtonHtml() + '</div>' + (!tests.length
      ? '<p class="profile-empty">No tests scheduled yet - check back soon.</p>'
      : tests.map(function (t) {
        return '<div style="display:flex;align-items:center;justify-content:space-between;border:1px solid #eee;border-radius:10px;padding:12px 16px;margin-bottom:10px;">' +
          '<div>' +
            '<div style="font-weight:700;color:#1A1A2E;">Test ' + t.test_number + (t.syllabus ? ' &middot; ' + esc(t.syllabus) : '') + '</div>' +
            '<div style="font-size:12.5px;color:#6b6b8a;">' + [t.test_date ? esc(t.test_date) : '', t.questions ? t.questions + ' Qs' : '', t.marks ? t.marks + ' marks' : '', t.duration_minutes ? t.duration_minutes + ' min' : ''].filter(Boolean).join(' &middot; ') + '</div>' +
            statusChipHtml(t) +
          '</div>' +
          '<button class="btn" data-schedule-view="' + t.id + '" style="background:#0F766E;color:#fff;border:none;border-radius:20px;padding:8px 18px;font-size:12.5px;font-weight:700;cursor:pointer;white-space:nowrap;">Open &rarr;</button>' +
        '</div>';
      }).join(''));
    var trackSwitchBtn = document.getElementById('scheduleTrackSwitch');
    if (trackSwitchBtn) trackSwitchBtn.addEventListener('click', function () { loadScheduleForCategory(null); });
    wireMaterialsButton();
    bodyEl.querySelectorAll('[data-schedule-view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var test = tests.filter(function (t) { return String(t.id) === btn.getAttribute('data-schedule-view'); })[0];
        renderScheduleDetail(test);
      });
    });
  }

  function statusChipHtml(t) {
    if (!window.LearnerDashboard) return '';
    var st = window.LearnerDashboard.testStatus(t);
    return '<div style="margin-top:6px;"><span class="ld-chip ld-chip--' + st.tone + '"><i class="fas ' + st.icon + '"></i> ' + esc(st.label) + '</span></div>';
  }

  function fmtWhen(iso) {
    return iso ? new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
  }

  function scheduleCard(label, iconClass, enabled, onClick) {
    var style = 'border:1px solid ' + (enabled ? '#0F766E' : '#eee') + ';border-radius:10px;padding:16px;text-align:center;cursor:' + (enabled ? 'pointer' : 'default') + ';opacity:' + (enabled ? '1' : '.45') + ';';
    var el = document.createElement('div');
    el.style.cssText = style;
    el.innerHTML = '<i class="fas ' + iconClass + '" style="font-size:22px;color:#0F766E;"></i><div style="margin-top:8px;font-weight:700;font-size:13px;color:#1A1A2E;">' + esc(label) + '</div>' +
      (!enabled ? '<div style="font-size:11px;color:#9999b0;margin-top:4px;">Not available yet</div>' : '');
    if (enabled && onClick) el.addEventListener('click', onClick);
    return el;
  }

  function renderScheduleDetail(test) {
    var bodyEl = document.getElementById('scheduleModalBody');
    bodyEl.innerHTML = '<button id="scheduleBackBtn" style="background:none;border:none;color:#0F766E;font-weight:700;cursor:pointer;margin-bottom:14px;">&larr; Back to schedule</button>' +
      '<div style="font-weight:700;color:#1A1A2E;margin-bottom:2px;">Test ' + test.test_number + (test.syllabus ? ' &middot; ' + esc(test.syllabus) : '') + '</div>' +
      (test.test_date ? '<div style="font-size:12.5px;color:#6b6b8a;margin-bottom:2px;">' + esc(test.test_date) + '</div>' : '') +
      '<div style="font-size:12.5px;color:#6b6b8a;margin-bottom:6px;">' + [test.questions ? test.questions + ' questions' : '', test.marks ? test.marks + ' marks' : '', test.duration_minutes ? test.duration_minutes + ' minutes' : ''].filter(Boolean).join(' &middot; ') + '</div>' +
      (test.requires_omr_upload && (test.paper_release_at || test.omr_upload_deadline)
        ? '<div style="font-size:12.5px;color:#374151;margin-bottom:6px;">' +
            (test.paper_release_at ? '<i class="fas fa-unlock" style="color:#0F766E;"></i> Paper unlocks ' + esc(fmtWhen(test.paper_release_at)) : '') +
            (test.paper_release_at && test.omr_upload_deadline ? ' &nbsp;&middot;&nbsp; ' : '') +
            (test.omr_upload_deadline ? '<i class="fas fa-hourglass-end" style="color:#C81240;"></i> Upload by ' + esc(fmtWhen(test.omr_upload_deadline)) : '') +
          '</div>'
        : '') +
      '<div style="margin-bottom:14px;">' + statusChipHtml(test) + '</div>' +
      '<div id="scheduleCardsGrid" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;"></div>' +
      '<div id="scheduleOmrUploadArea" style="margin-top:16px;"></div>' +
      '<div id="scheduleResultArea" style="margin-top:16px;"></div>';

    document.getElementById('scheduleBackBtn').addEventListener('click', renderScheduleList);

    var grid = document.getElementById('scheduleCardsGrid');
    grid.appendChild(scheduleCard('Test Paper', 'fa-file-alt', !!test.question_paper_url, function () { window.open(test.question_paper_url, '_blank'); }));
    if (test.requires_omr_upload) {
      grid.appendChild(scheduleCard('Blank OMR', 'fa-clipboard-list', !!test.blank_omr_url, function () { window.open(test.blank_omr_url, '_blank'); }));
    }
    grid.appendChild(scheduleCard('Solution', 'fa-lightbulb', !!test.solution_url, function () { window.open(test.solution_url, '_blank'); }));
    grid.appendChild(scheduleCard('Result', 'fa-chart-simple', !!test.result, function () { renderResultArea(test); }));

    if (test.requires_omr_upload) {
      renderOmrUploadArea(test);
    }
  }

  function renderResultArea(test) {
    var area = document.getElementById('scheduleResultArea');
    var r = test.result;
    if (!r) { area.innerHTML = ''; return; }
    var stat = function (label, value) {
      return '<div style="text-align:center;"><div style="font-size:20px;font-weight:800;color:#1A1A2E;">' + (value != null ? esc(String(value)) : '-') + '</div>' +
        '<div style="font-size:11px;color:#9999b0;text-transform:uppercase;letter-spacing:.04em;">' + esc(label) + '</div></div>';
    };
    var breakdownRows = Array.isArray(r.breakdown) ? r.breakdown.map(function (q) {
      var statusColor = q.status === 'correct' ? '#0F766E' : q.status === 'wrong' ? '#C81240' : '#9999b0';
      return '<tr><td style="padding:6px 10px;font-size:12.5px;color:#374151;">Q' + esc(String(q.q)) + '</td>' +
        '<td style="padding:6px 10px;font-size:12.5px;font-weight:700;color:' + statusColor + ';text-transform:capitalize;">' + esc(q.status || '-') + '</td>' +
        '<td style="padding:6px 10px;font-size:12.5px;color:#6b6b8a;">' + (q.marks != null ? esc(String(q.marks)) : '-') + '</td></tr>';
    }).join('') : '';

    area.innerHTML =
      '<div style="border:1px solid #eee;border-radius:10px;padding:16px;">' +
        '<div style="font-weight:700;color:#1A1A2E;margin-bottom:12px;">Your Result</div>' +
        // Results are entered as Marks + Rank only; Correct/Wrong show
        // only for older results that were entered with them.
        (function () {
          var stats = [stat('Marks', r.total_marks)];
          if (r.correct_count != null) stats.push(stat('Correct', r.correct_count));
          if (r.wrong_count != null) stats.push(stat('Wrong', r.wrong_count));
          if (r.rank != null) stats.push(stat('Rank', r.rank));
          return '<div style="display:grid;grid-template-columns:repeat(' + stats.length + ',1fr);gap:10px;margin-bottom:' + (breakdownRows ? '16px' : '0') + ';">' + stats.join('') + '</div>';
        })() +
        (breakdownRows
          ? '<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;"><thead><tr>' +
              '<th style="text-align:left;padding:6px 10px;font-size:11px;color:#9999b0;text-transform:uppercase;">Question</th>' +
              '<th style="text-align:left;padding:6px 10px;font-size:11px;color:#9999b0;text-transform:uppercase;">Status</th>' +
              '<th style="text-align:left;padding:6px 10px;font-size:11px;color:#9999b0;text-transform:uppercase;">Marks</th>' +
            '</tr></thead><tbody>' + breakdownRows + '</tbody></table></div>'
          : '') +
      '</div>';
  }

  function renderOmrUploadArea(test) {
    var area = document.getElementById('scheduleOmrUploadArea');
    var alreadySubmittedNote = test.my_upload
      ? '<p class="profile-empty">You submitted on ' + esc(new Date(test.my_upload.uploaded_at).toLocaleString('en-IN')) + '. ' + (test.upload_open ? 'You can re-upload to replace it until the deadline. ' : '') + 'Your result will be published within 15 days, either on your WhatsApp group or here in your schedule.</p>'
      : '';
    if (!test.upload_open) {
      area.innerHTML = alreadySubmittedNote ||
        '<p class="profile-empty"><i class="fas fa-lock"></i> Upload window is closed for this test. &nbsp;' +
        '<span id="scheduleOmrRefreshBtn" style="cursor:pointer;color:#0F766E;font-weight:700;text-decoration:underline;font-size:12px;">Refresh</span></p>';
      var rfBtn = document.getElementById('scheduleOmrRefreshBtn');
      if (rfBtn) rfBtn.addEventListener('click', function () { loadScheduleForCategory(scheduleState.category); });
      return;
    }
    area.innerHTML = alreadySubmittedNote +
      '<label style="font-weight:700;font-size:13px;color:#1A1A2E;display:block;margin-bottom:4px;">' + (test.my_upload ? 'Re-upload your answer sheet' : 'Upload your answer sheet (photo or PDF)') + '</label>' +
      '<p style="font-size:12px;color:#6b6b8a;margin:0 0 10px;">Lay the OMR sheet flat in good light and capture all four corners. Max 20 MB.' + (test.omr_upload_deadline ? ' Deadline: <strong>' + esc(fmtWhen(test.omr_upload_deadline)) + '</strong>.' : '') + '</p>' +
      '<input type="file" id="scheduleOmrFile" accept="image/*,application/pdf" style="display:block;margin-bottom:10px;">' +
      '<button id="scheduleOmrSubmit" style="background:#C81240;color:#fff;border:none;border-radius:20px;padding:9px 20px;font-size:12.5px;font-weight:700;cursor:pointer;">Submit</button>' +
      '<div id="scheduleOmrMsg" style="margin-top:8px;font-size:12.5px;"></div>';

    document.getElementById('scheduleOmrSubmit').addEventListener('click', function () {
      var fileInput = document.getElementById('scheduleOmrFile');
      var msgEl = document.getElementById('scheduleOmrMsg');
      if (!fileInput.files[0]) { msgEl.textContent = 'Choose a photo or PDF of your filled answer sheet first.'; msgEl.style.color = '#C81240'; return; }
      msgEl.textContent = 'Uploading…'; msgEl.style.color = '#6b6b8a';
      uploadAnswerSheet(scheduleState.slug, test.id, fileInput.files[0])
        .then(function () {
          msgEl.innerHTML = '<strong>Submitted! We have received your answer sheet.</strong><br>Your result will be published within 15 days, either on your WhatsApp group or here in your schedule.'; msgEl.style.color = '#0F766E';
          document.getElementById('scheduleOmrSubmit').disabled = true;
          // Lets the dashboard behind the modal refresh its status chips.
          try { window.dispatchEvent(new CustomEvent('learner:upload-done')); } catch (e) { /* old browsers */ }
        })
        .catch(function (err) { msgEl.textContent = err.message || 'Upload failed.'; msgEl.style.color = '#C81240'; });
    });
  }

  window.ScheduleModal = { open: openScheduleModal, openTest: openTest, openMaterials: openMaterials };

})();
