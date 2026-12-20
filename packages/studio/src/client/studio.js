(() => {
  const OVERLAY_TYPE = 'archimancy.studio.overlay/v1';
  const appOrigin = document.body.dataset.appOrigin || '';
  const state = {
    mode: 'observe',
    view: 'full',
    viewport: 1440,
    snapshot: null,
    selectedRepoIds: new Set(),
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  function formatPinLabel(pin) {
    if (pin.sourceLocation?.file) {
      const base = pin.sourceLocation.file.split('/').pop() || pin.sourceLocation.file;
      return `#${pin.pinNumber} ${base}:${pin.sourceLocation.line}`;
    }
    return `#${pin.pinNumber} ${(pin.componentStack?.[0] || pin.selector || 'element').slice(0, 28)}`;
  }

  function applyViewportWidth() {
    const iframe = $('app-preview-iframe');
    if (!iframe) return;
    iframe.style.maxWidth = `${state.viewport}px`;
  }

  function setMode(mode) {
    state.mode = mode;
    for (const btn of document.querySelectorAll('[data-mode]')) {
      btn.classList.toggle('is-active', btn.dataset.mode === mode);
    }
    const hint = $('preview-mode-hint');
    if (hint) {
      hint.textContent = mode === 'annotate'
        ? 'Annotate active — hover and click any element inside preview to drop numbered DOM pins'
        : 'Observe active — interact freely with the live application preview';
    }
    const iframe = $('app-preview-iframe');
    if (iframe?.contentWindow) {
      iframe.contentWindow.postMessage({ type: OVERLAY_TYPE, action: 'mode-changed', mode }, '*');
    }
  }

  function setView(view) {
    state.view = view;
    for (const btn of document.querySelectorAll('[data-view]')) {
      btn.classList.toggle('is-active', btn.dataset.view === view);
    }
    $('stage-full')?.classList.toggle('is-active', view === 'full');
    $('stage-split')?.classList.toggle('is-active', view === 'split');
    $('stage-diffs')?.classList.toggle('is-active', view === 'diffs');
  }

  function renderWorkspace() {
    const ws = state.snapshot?.workspace;
    if (!ws) return;
    if (state.selectedRepoIds.size === 0) {
      for (const repo of ws.repos) {
        if (repo.defaultSelected) state.selectedRepoIds.add(repo.id);
      }
    }
    const repoText = $('repo-pills-text');
    if (repoText) repoText.textContent = ws.repos.map((r) => r.name).join(' · ');
    const repoBtn = $('btn-linked-repos');
    if (repoBtn) repoBtn.textContent = `Linked Repos (${state.selectedRepoIds.size})`;
    const popover = $('repo-popover');
    if (popover) {
      popover.innerHTML = ws.repos
        .map((repo) => `
          <label class="repo-option">
            <input type="checkbox" data-repo-id="${escapeHtml(repo.id)}" ${state.selectedRepoIds.has(repo.id) ? 'checked' : ''} />
            <span>${escapeHtml(repo.name)} <span class="muted">(${escapeHtml(repo.kind)})</span></span>
          </label>
        `)
        .join('');
      for (const box of popover.querySelectorAll('input[data-repo-id]')) {
        box.addEventListener('change', (ev) => {
          const id = ev.target.dataset.repoId;
          if (ev.target.checked) state.selectedRepoIds.add(id);
          else state.selectedRepoIds.delete(id);
          if (repoBtn) repoBtn.textContent = `Linked Repos (${state.selectedRepoIds.size})`;
        });
      }
    }
  }

  function renderPinsAndThread() {
    const pins = state.snapshot?.pins ?? [];
    const runs = state.snapshot?.runs ?? [];
    const latestRun = runs[runs.length - 1];
    const thread = state.snapshot?.thread ?? [];

    const branchPill = $('branch-pill');
    if (branchPill) {
      branchPill.textContent = latestRun?.databaseBranch
        ? `branch: ${latestRun.branchName} ← ${latestRun.databaseBranch.sourceEnvironment}`
        : 'branch: local';
    }

    const gateBadge = $('run-gate-badge');
    if (gateBadge) {
      gateBadge.className = 'pill';
      if (!latestRun) {
        gateBadge.classList.add('pill-gate-idle');
        gateBadge.textContent = 'No Active Run';
      } else if (latestRun.gateStatus?.passed) {
        gateBadge.classList.add('pill-gate-pass');
        gateBadge.textContent = 'All Gates Passed';
      } else if (latestRun.state === 'blocked_by_review') {
        gateBadge.classList.add('pill-gate-blocked');
        gateBadge.textContent = 'Blocked by Reviewer';
      } else {
        gateBadge.classList.add('pill-gate-idle');
        gateBadge.textContent = `Run: ${latestRun.state}`;
      }
    }

    const chips = $('pin-chips');
    if (chips) {
      chips.innerHTML = pins
        .map((pin) => `<span class="pin-chip">${escapeHtml(formatPinLabel(pin))}</span>`)
        .join('');
    }

    const list = $('thread-messages');
    if (list) {
      list.innerHTML = thread
        .map((msg) => {
          const run = runs.find((candidate) => candidate.id === msg.runId);
          const gatesHtml = msg.role === 'agent' && run?.deliverables
            ? `<div class="msg-gates">
                <span class="pill ${run.gateStatus?.gates.designBrief ? 'pill-gate-pass' : 'pill-gate-blocked'}">Design Brief ${run.gateStatus?.gates.designBrief ? '✓' : '✗'}</span>
                <span class="pill ${run.gateStatus?.gates.testsPassed ? 'pill-gate-pass' : 'pill-gate-blocked'}">${run.deliverables.contributedTests.passed}/${run.deliverables.contributedTests.total} Tests</span>
                <span class="pill ${run.gateStatus?.gates.isolatedReviewerZeroHigh ? 'pill-gate-pass' : 'pill-gate-blocked'}">Reviewer: ${run.deliverables.isolatedReviewScorecard.counts.high} High</span>
              </div>`
            : '';
          return `<div class="msg-card ${msg.role === 'agent' ? 'is-agent' : ''}"><div>${escapeHtml(msg.text)}</div>${gatesHtml}</div>`;
        })
        .join('');
    }
  }

  function renderDeliverables() {
    const runs = state.snapshot?.runs ?? [];
    const latestRun = runs[runs.length - 1];
    const bar = $('deliverable-gates-bar');
    const diffs = $('pin-diffs-list');
    const card = $('reviewer-scorecard');

    if (!latestRun?.deliverables) {
      if (bar) bar.innerHTML = '<span class="muted">Start a Workbench run from the Agent Thread to populate Deliverable Gates.</span>';
      if (diffs) diffs.innerHTML = '';
      if (card) card.innerHTML = '<span class="muted">No isolated review scorecard yet.</span>';
      return;
    }

    const d = latestRun.deliverables;
    const g = latestRun.gateStatus?.gates;
    if (bar) {
      bar.innerHTML = [
        `<span class="pill ${g?.designBrief ? 'pill-gate-pass' : 'pill-gate-blocked'}">Design Brief ${g?.designBrief ? '✓' : '✗'}</span>`,
        `<span class="pill ${g?.testsPassed ? 'pill-gate-pass' : 'pill-gate-blocked'}">Tests Added (${d.contributedTests.passed}/${d.contributedTests.total})</span>`,
        `<span class="pill ${g?.isolatedReviewerZeroHigh ? 'pill-gate-pass' : 'pill-gate-blocked'}">Isolated Reviewer: ${d.isolatedReviewScorecard.counts.high} High · ${d.isolatedReviewScorecard.counts.low} Low</span>`,
        `<span class="pill ${g?.perPinVisualDiffsComplete ? 'pill-gate-pass' : 'pill-gate-blocked'}">Per-Pin Visual Diffs (${d.perPinVisualDiffs.length})</span>`,
        `<span class="pill ${g?.auditPassed ? 'pill-gate-pass' : 'pill-gate-blocked'}">archimancy audit ${g?.auditPassed ? 'PASS ✓' : 'FAIL ✗'}</span>`,
      ].join('');
    }

    if (diffs) {
      diffs.innerHTML = d.perPinVisualDiffs
        .map((entry) => `
          <div class="diff-card">
            <div class="diff-card-head">
              <span>Pin #${entry.pinNumber} · ${escapeHtml(entry.label)} — ${escapeHtml(entry.note)}</span>
              ${entry.playwrightTraceUrl ? `<a class="pill-subtle" href="${escapeHtml(entry.playwrightTraceUrl)}" target="_blank" rel="noreferrer">Playwright Trace ${escapeHtml(entry.durationLabel || '')}</a>` : ''}
            </div>
            <div class="diff-pair">
              <div class="diff-pane"><div class="diff-pane-label">BEFORE</div><img src="${escapeHtml(entry.beforeSnapshot)}" alt="Before pin ${entry.pinNumber}" /></div>
              <div class="diff-pane"><div class="diff-pane-label">AFTER</div><img src="${escapeHtml(entry.afterSnapshot)}" alt="After pin ${entry.pinNumber}" /></div>
            </div>
          </div>
        `)
        .join('');
    }

    if (card) {
      const sc = d.isolatedReviewScorecard;
      const checksHtml = sc.checks
        .map((chk) => `<div>${chk.passed ? '✓' : '✗'} ${escapeHtml(chk.label)}</div>`)
        .join('');
      const findingsHtml = sc.findings
        .map((f) => `
          <div class="scorecard-finding ${f.severity === 'high' ? 'is-high' : ''}">
            <div><strong>${escapeHtml(f.severity.toUpperCase())}</strong> · <code>${escapeHtml(f.file)}:${f.line}</code></div>
            <div>${escapeHtml(f.summary)}</div>
          </div>
        `)
        .join('');
      card.innerHTML = `
        <div class="gates-strip">
          <span class="pill ${sc.counts.high === 0 ? 'pill-gate-pass' : 'pill-gate-blocked'}">${sc.counts.high} High Priority Issues</span>
          <span class="pill-subtle">${sc.counts.medium} Medium · ${sc.counts.low} Low</span>
        </div>
        <div class="scorecard-checks">${checksHtml}</div>
        ${findingsHtml || '<div class="muted">No reviewer findings recorded.</div>'}
      `;
    }
  }

  function renderTelemetry() {
    const telemetry = state.snapshot?.telemetry;
    const toggle = $('telemetry-toggle');
    if (toggle && telemetry?.badgeLabel) {
      toggle.textContent = telemetry.badgeLabel;
    }
    const bars = $('waterfall-bars');
    if (bars && telemetry) {
      const total = Math.max(1, telemetry.totalMs || 1);
      bars.innerHTML = telemetry.phases
        .map((phase) => {
          const left = Math.min(95, (phase.offsetMs / total) * 100);
          const width = Math.max(2, Math.min(100 - left, (phase.durationMs / total) * 100));
          return `
            <div class="waterfall-row">
              <span>${escapeHtml(phase.name)}</span>
              <div class="waterfall-track">
                <div class="waterfall-bar ${phase.status === 'cached' ? 'is-cached' : phase.status === 'error' ? 'is-error' : ''}" style="left:${left}%;width:${width}%"></div>
              </div>
              <span class="muted">${phase.durationMs}ms</span>
            </div>
          `;
        })
        .join('');
    }
    const spark = $('heap-sparkline');
    if (spark && telemetry?.heapSparkline?.length) {
      const pts = telemetry.heapSparkline;
      const maxVal = Math.max(512, ...pts.map((p) => p.usedMiB));
      const coords = pts
        .map((p, i) => {
          const x = pts.length === 1 ? 10 : (i / (pts.length - 1)) * 220;
          const y = 60 - (p.usedMiB / maxVal) * 52;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');
      spark.innerHTML = `<svg viewBox="0 0 220 64" width="100%" height="64" aria-label="V8 Heap Sparkline"><polyline fill="none" stroke="#2dd4bf" stroke-width="2" points="${coords}" /></svg><div class="muted">Latest heap: ${telemetry.latestHeapMiB ?? '--'} MiB</div>`;
    }

    const diags = $('diagnostics-list');
    if (diags) {
      const cards = state.snapshot?.diagnostics ?? [];
      diags.innerHTML = cards.length === 0
        ? '<div class="muted">No active compiler diagnostics.</div>'
        : cards
            .map((d) => `
              <div class="diagnostic-card">
                <div><strong>${escapeHtml(d.code)}</strong>: ${escapeHtml(d.summary)}</div>
                ${d.editorLinks ? `<div><a href="${escapeHtml(d.editorLinks.vscode)}">${escapeHtml(d.file)}:${d.line}</a></div>` : ''}
                ${d.why ? `<div class="muted">why: ${escapeHtml(d.why)}</div>` : ''}
                ${d.fix ? `<div>fix: ${escapeHtml(d.fix)}</div>` : ''}
              </div>
            `)
            .join('');
    }

    const checks = $('manifest-checks-list');
    if (checks) {
      const items = state.snapshot?.manifestChecks ?? [];
      checks.innerHTML = items
        .map((item) => `<div>${item.status === 'pass' ? '✓' : '✗'} ${escapeHtml(item.label)}</div>`)
        .join('');
    }
  }

  async function refreshSnapshot() {
    const res = await fetch('/v1/studio/snapshot', { credentials: 'same-origin' });
    if (!res.ok) return;
    state.snapshot = await res.json();
    renderWorkspace();
    renderPinsAndThread();
    renderDeliverables();
    renderTelemetry();
  }

  async function startWorkbenchRun() {
    const input = $('composer-input');
    const prompt = input?.value?.trim();
    if (!prompt) return;
    const res = await fetch('/v1/studio/runs', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-archimancy-csrf': '1',
      },
      body: JSON.stringify({
        prompt,
        selectedRepoIds: [...state.selectedRepoIds],
      }),
    });
    if (res.ok && input) {
      input.value = '';
      await refreshSnapshot();
    }
  }

  function connectSse() {
    const source = new EventSource('/v1/events');
    for (const eventName of ['graph-updated', 'compile-phase', 'warm-edit-completed', 'startup-phase', 'diagnostic-batch', 'workbench-run-updated']) {
      source.addEventListener(eventName, () => {
        void refreshSnapshot();
      });
    }
  }

  window.addEventListener('message', async (event) => {
    const data = event.data;
    if (!data || data.type !== OVERLAY_TYPE) return;
    if (data.action === 'pin-added' && data.pin) {
      await fetch('/v1/studio/pins', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-archimancy-csrf': '1' },
        body: JSON.stringify(data.pin),
      });
      await refreshSnapshot();
    }
  });

  for (const btn of document.querySelectorAll('[data-mode]')) {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  }
  for (const btn of document.querySelectorAll('[data-view]')) {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  }
  for (const btn of document.querySelectorAll('[data-viewport]')) {
    btn.addEventListener('click', () => {
      state.viewport = Number(btn.dataset.viewport) || 1440;
      for (const candidate of document.querySelectorAll('[data-viewport]')) {
        candidate.classList.toggle('is-active', candidate === btn);
      }
      applyViewportWidth();
    });
  }

  $('telemetry-toggle')?.addEventListener('click', () => {
    $('telemetry-drawer')?.classList.toggle('is-collapsed');
  });
  $('btn-pin-element')?.addEventListener('click', () => setMode('annotate'));
  $('btn-linked-repos')?.addEventListener('click', () => {
    $('repo-popover')?.classList.toggle('is-hidden');
  });
  $('btn-send-run')?.addEventListener('click', () => void startWorkbenchRun());

  if (appOrigin) {
    const mainIframe = $('app-preview-iframe');
    const baseIframe = $('split-base-iframe');
    const branchIframe = $('split-branch-iframe');
    if (mainIframe) mainIframe.src = appOrigin;
    if (baseIframe) baseIframe.src = appOrigin;
    if (branchIframe) branchIframe.src = appOrigin;
  }

  applyViewportWidth();
  void refreshSnapshot();
  connectSse();
})();
