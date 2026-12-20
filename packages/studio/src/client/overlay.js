(() => {
  const OVERLAY_TYPE = 'archimancy.studio.overlay/v1';
  let active = false;
  let pinCounter = 1;
  let highlightBox = null;

  function ensureHighlightBox() {
    if (highlightBox) return highlightBox;
    highlightBox = document.createElement('div');
    highlightBox.setAttribute('data-archimancy-studio-overlay', 'highlight');
    Object.assign(highlightBox.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: '2147483646',
      border: '2px solid #526eff',
      background: 'rgba(82, 110, 255, 0.14)',
      borderRadius: '4px',
      display: 'none',
    });
    document.body.appendChild(highlightBox);
    return highlightBox;
  }

  function selectorFor(el) {
    const parts = [];
    let cursor = el;
    while (cursor && cursor.nodeType === 1 && parts.length < 5) {
      const testId = cursor.getAttribute('data-testid');
      if (testId) {
        parts.unshift(`[data-testid="${testId}"]`);
        break;
      }
      if (cursor.id) {
        parts.unshift(`#${cursor.id}`);
        break;
      }
      parts.unshift(cursor.tagName.toLowerCase());
      cursor = cursor.parentElement;
    }
    return parts.join(' > ') || 'body';
  }

  function reactFiberSource(el) {
    const attr = el.getAttribute?.('data-archimancy-source');
    if (attr) {
      const match = /^([^:]+):(\d+)(?::(\d+))?$/u.exec(attr.trim());
      if (match) {
        return {
          file: match[1],
          line: Number(match[2]),
          ...(match[3] ? { column: Number(match[3]) } : {}),
        };
      }
    }
    const fiberKey = Object.keys(el).find((key) => key.startsWith('__reactFiber$'));
    const fiber = fiberKey ? el[fiberKey] : undefined;
    const src = fiber?._debugSource;
    if (src?.fileName && src?.lineNumber) {
      return {
        file: String(src.fileName),
        line: Number(src.lineNumber),
        ...(src.columnNumber ? { column: Number(src.columnNumber) } : {}),
      };
    }
    return undefined;
  }

  function setActive(next) {
    active = Boolean(next);
    if (!active && highlightBox) highlightBox.style.display = 'none';
  }

  window.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'i') {
      event.preventDefault();
      setActive(!active);
    }
  });

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (data?.type === OVERLAY_TYPE && data.action === 'mode-changed') {
      setActive(data.mode === 'annotate');
    }
  });

  document.addEventListener('mousemove', (event) => {
    if (!active) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('[data-archimancy-studio-overlay]')) return;
    const rect = target.getBoundingClientRect();
    const box = ensureHighlightBox();
    box.style.display = 'block';
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  }, true);

  document.addEventListener('click', (event) => {
    if (!active) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('[data-archimancy-studio-overlay]')) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = target.getBoundingClientRect();
    const sourceLocation = reactFiberSource(target);
    const pin = {
      pinNumber: pinCounter++,
      routeUrl: window.location.pathname + window.location.search,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      selector: selectorFor(target),
      domSubtreeHtml: target.outerHTML.slice(0, 2048),
      componentStack: [],
      ...(sourceLocation ? { sourceLocation } : {}),
      boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      note: '',
    };
    window.parent?.postMessage({ type: OVERLAY_TYPE, action: 'pin-added', pin }, '*');
  }, true);
})();
