(() => {
  const root = document.documentElement;
  const langToggle = document.getElementById('lang-toggle');
  const themeToggle = document.getElementById('theme-toggle');
  const tocToggle = document.getElementById('toc-toggle');
  const sidebar = document.getElementById('sidebar-nav');
  const themeLabelTh = document.getElementById('theme-label-th');
  const themeLabelEn = document.getElementById('theme-label-en');

  function readStorage(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Ignore storage errors (private mode, restricted origins).
    }
  }

  function applyLang(lang) {
    const next = lang === 'en' ? 'en' : 'th';
    root.dataset.lang = next;
    root.lang = next;
    if (langToggle) {
      langToggle.setAttribute('aria-pressed', String(next === 'en'));
    }
    const searchInput = document.getElementById('docs-search');
    if (searchInput) {
      searchInput.placeholder =
        next === 'en'
          ? 'Search commands, use cases, flags...'
          : 'ค้นหาคำสั่ง, Use case, flag...';
    }
    writeStorage('octo-docs-lang', next);
    if (typeof renderSearchResults === 'function') {
      renderSearchResults();
    }
  }

  const diagramFrames = Array.from(document.querySelectorAll('iframe[data-diagram-frame]'));

  function syncFrameTheme(frame, theme) {
    try {
      const doc = frame.contentDocument;
      const win = frame.contentWindow;
      if (!doc || !doc.documentElement) {
        return;
      }
      const current = doc.documentElement.getAttribute('data-theme');
      if (current === theme) {
        return;
      }
      if (win && win.Archify && win.Archify.theme && typeof win.Archify.theme.toggle === 'function') {
        win.Archify.theme.toggle();
      } else {
        doc.documentElement.setAttribute('data-theme', theme);
      }
    } catch {
      // Ignore cross-origin or pre-load frame errors.
    }
  }

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    root.dataset.theme = next;
    if (themeToggle) {
      themeToggle.setAttribute('aria-pressed', String(next === 'light'));
    }
    if (themeLabelTh) {
      themeLabelTh.textContent = next === 'dark' ? 'สว่าง' : 'มืด';
    }
    if (themeLabelEn) {
      themeLabelEn.textContent = next === 'dark' ? 'Light' : 'Dark';
    }
    writeStorage('octo-docs-theme', next);
    writeStorage('archify-theme', next);
    for (const frame of diagramFrames) {
      syncFrameTheme(frame, next);
    }
  }

  for (const frame of diagramFrames) {
    frame.addEventListener('load', () => {
      syncFrameTheme(frame, root.dataset.theme === 'light' ? 'light' : 'dark');
    });
  }

  const savedLang = readStorage('octo-docs-lang');
  if (savedLang === 'en' || savedLang === 'th') {
    applyLang(savedLang);
  }

  // Default to Cover Midnight Navy (dark) so the portal harmonizes with cover.jpg immediately
  const savedTheme = readStorage('octo-docs-theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    applyTheme(savedTheme);
  } else {
    applyTheme('dark');
  }

  if (langToggle) {
    langToggle.addEventListener('click', () => {
      applyLang(root.dataset.lang === 'th' ? 'en' : 'th');
    });
  }

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark');
    });
  }

  if (tocToggle && sidebar) {
    tocToggle.addEventListener('click', () => {
      const open = sidebar.classList.toggle('is-open');
      tocToggle.setAttribute('aria-expanded', String(open));
    });
  }

  const tocLinks = Array.from(document.querySelectorAll('.toc-link'));
  const outlineLinks = Array.from(document.querySelectorAll('.outline-link'));

  for (const link of tocLinks) {
    link.addEventListener('click', () => {
      if (sidebar && sidebar.classList.contains('is-open')) {
        sidebar.classList.remove('is-open');
        if (tocToggle) {
          tocToggle.setAttribute('aria-expanded', 'false');
        }
      }
    });
  }

  // Package manager switcher tabs (npx / bunx / npm / bun)
  const PKG_COMMANDS = {
    npx: '# Run instantly without installing (Node.js 22+ or Bun)\nnpx octo-ai init --preset auto --merge',
    bunx: '# Run instantly with Bun\nbunx octo-ai init --preset auto --merge',
    npm: '# Install globally via npm (provides both `octo` and `octo-ai`)\nnpm install -g octo-ai\nocto init --preset auto --merge\nocto doctor',
    bun: '# Install globally via Bun (provides both `octo` and `octo-ai`)\nbun add -g octo-ai\nocto init --preset auto --merge\nocto doctor',
  };

  const pkgTabs = Array.from(document.querySelectorAll('[data-pkg-tab]'));
  const pkgCode = document.getElementById('quickstart-pkg-code');
  for (const tab of pkgTabs) {
    tab.addEventListener('click', () => {
      const mgr = tab.getAttribute('data-pkg-tab');
      if (!mgr || !PKG_COMMANDS[mgr] || !pkgCode) {
        return;
      }
      for (const other of pkgTabs) {
        other.setAttribute('aria-selected', String(other === tab));
      }
      pkgCode.textContent = PKG_COMMANDS[mgr];
    });
  }

  // Copy buttons (standard code blocks + right-rail mini command)
  async function writeClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below.
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      return true;
    } catch {
      return false;
    }
  }

  const copyButtons = Array.from(document.querySelectorAll('[data-copy]'));
  for (const button of copyButtons) {
    button.addEventListener('click', async () => {
      const block = button.closest('.code-block');
      const codeEl = block ? block.querySelector('pre code') : null;
      if (!codeEl) {
        return;
      }
      const ok = await writeClipboard(codeEl.textContent || '');
      if (!ok) {
        return;
      }
      const thSpan = button.querySelector('.lang-th');
      const enSpan = button.querySelector('.lang-en');
      button.classList.add('is-copied');
      if (thSpan) thSpan.textContent = 'คัดลอกแล้ว';
      if (enSpan) enSpan.textContent = 'Copied';
      window.setTimeout(() => {
        button.classList.remove('is-copied');
        if (thSpan) thSpan.textContent = 'คัดลอก';
        if (enSpan) enSpan.textContent = 'Copy';
      }, 1600);
    });
  }

  const directCopyButtons = Array.from(document.querySelectorAll('[data-copy-text]'));
  for (const button of directCopyButtons) {
    button.addEventListener('click', async () => {
      const text = button.getAttribute('data-copy-text') || '';
      const ok = await writeClipboard(text);
      if (!ok) {
        return;
      }
      const thSpan = button.querySelector('.lang-th');
      const enSpan = button.querySelector('.lang-en');
      if (thSpan || enSpan) {
        if (thSpan) thSpan.textContent = 'แล้ว';
        if (enSpan) enSpan.textContent = 'Copied';
        window.setTimeout(() => {
          if (thSpan) thSpan.textContent = 'คัดลอก';
          if (enSpan) enSpan.textContent = 'Copy';
        }, 1400);
      } else {
        const orig = button.textContent;
        button.textContent = root.dataset.lang === 'en' ? 'Copied' : 'แล้ว';
        window.setTimeout(() => {
          button.textContent = orig;
        }, 1400);
      }
    });
  }

  // Client-side Quick Search (`/` or Cmd/Ctrl+K)
  const searchInput = document.getElementById('docs-search');
  const searchResults = document.getElementById('search-results');
  let selectedIndex = -1;
  let currentMatches = [];

  function extractLangText(el, lang) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    const removeSelector = lang === 'en' ? '.lang-th' : '.lang-en';
    clone.querySelectorAll(removeSelector).forEach((node) => node.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  const searchIndex = [];
  const indexedNodes = Array.from(
    document.querySelectorAll('main section[id], .usecase-card[id], .command-block[id]'),
  );
  for (const node of indexedNodes) {
    const heading = node.querySelector('h1, h2, h3');
    const firstPara = node.querySelector('p');
    const kind = node.classList.contains('command-block')
      ? 'CLI'
      : node.classList.contains('usecase-card')
        ? 'Use case'
        : 'Section';
    const titleTh = extractLangText(heading, 'th') || extractLangText(heading, 'en');
    const titleEn = extractLangText(heading, 'en') || extractLangText(heading, 'th');
    const descTh = extractLangText(firstPara, 'th');
    const descEn = extractLangText(firstPara, 'en');
    const haystack = [
      titleTh,
      titleEn,
      descTh,
      descEn,
      (node.textContent || '').replace(/\s+/g, ' ').slice(0, 800),
    ]
      .join(' ')
      .toLowerCase();

    searchIndex.push({
      id: node.id,
      kind,
      titleTh,
      titleEn,
      descTh,
      descEn,
      haystack,
      element: node,
    });
  }

  function closeSearch() {
    if (searchResults) {
      searchResults.hidden = true;
    }
    selectedIndex = -1;
  }

  function jumpToItem(item) {
    closeSearch();
    if (searchInput) {
      searchInput.blur();
    }
    item.element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    item.element.classList.remove('search-highlight');
    void item.element.offsetWidth;
    item.element.classList.add('search-highlight');
    window.history.replaceState(null, '', `#${item.id}`);
  }

  function renderSearchResults() {
    if (!searchInput || !searchResults) {
      return;
    }
    const query = searchInput.value.trim().toLowerCase();
    if (!query) {
      closeSearch();
      return;
    }

    const lang = root.dataset.lang === 'en' ? 'en' : 'th';
    currentMatches = searchIndex
      .filter((entry) => entry.haystack.includes(query))
      .slice(0, 8);
    selectedIndex = currentMatches.length > 0 ? 0 : -1;

    searchResults.innerHTML = '';
    if (currentMatches.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = lang === 'en' ? 'No matching sections or commands.' : 'ไม่พบหัวข้อหรือคำสั่งที่ตรงกัน';
      searchResults.appendChild(empty);
      searchResults.hidden = false;
      return;
    }

    currentMatches.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === selectedIndex ? 'search-result-item is-selected' : 'search-result-item';
      const top = document.createElement('div');
      top.className = 'search-result-top';
      const title = document.createElement('span');
      title.className = 'search-result-title';
      title.textContent = lang === 'en' ? item.titleEn : item.titleTh;
      const badge = document.createElement('span');
      badge.className = 'search-result-kind';
      badge.textContent = item.kind;
      top.appendChild(title);
      top.appendChild(badge);
      btn.appendChild(top);

      const snippetText = lang === 'en' ? item.descEn : item.descTh;
      if (snippetText) {
        const snippet = document.createElement('span');
        snippet.className = 'search-result-snippet';
        snippet.textContent = snippetText;
        btn.appendChild(snippet);
      }

      btn.addEventListener('click', () => jumpToItem(item));
      searchResults.appendChild(btn);
    });

    searchResults.hidden = false;
  }

  function updateSearchSelection() {
    if (!searchResults) return;
    const items = Array.from(searchResults.querySelectorAll('.search-result-item'));
    items.forEach((el, idx) => {
      el.classList.toggle('is-selected', idx === selectedIndex);
      if (idx === selectedIndex) {
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  if (searchInput && searchResults) {
    searchInput.addEventListener('input', renderSearchResults);
    searchInput.addEventListener('focus', () => {
      if (searchInput.value.trim().length > 0) {
        renderSearchResults();
      }
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSearch();
        searchInput.blur();
      } else if (e.key === 'ArrowDown' && currentMatches.length > 0) {
        e.preventDefault();
        selectedIndex = (selectedIndex + 1) % currentMatches.length;
        updateSearchSelection();
      } else if (e.key === 'ArrowUp' && currentMatches.length > 0) {
        e.preventDefault();
        selectedIndex = (selectedIndex - 1 + currentMatches.length) % currentMatches.length;
        updateSearchSelection();
      } else if (e.key === 'Enter' && selectedIndex >= 0 && currentMatches[selectedIndex]) {
        e.preventDefault();
        jumpToItem(currentMatches[selectedIndex]);
      }
    });

    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement ? document.activeElement.tagName : '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (e.key === '/' && !typing) {
        e.preventDefault();
        searchInput.focus();
      }
    });

    document.addEventListener('click', (e) => {
      const box = searchInput.closest('.search-box');
      if (box && !box.contains(e.target)) {
        closeSearch();
      }
    });
  }

  // Dual scroll-spy for left TOC rail and right outline rail
  const observedTargets = Array.from(document.querySelectorAll('main section[id], .usecase-card[id]'));
  if ('IntersectionObserver' in window && observedTargets.length > 0) {
    const leftMap = new Map();
    for (const link of tocLinks) {
      const href = link.getAttribute('href');
      if (href && href.startsWith('#')) {
        leftMap.set(href.slice(1), link);
      }
    }
    const rightMap = new Map();
    for (const link of outlineLinks) {
      const href = link.getAttribute('href');
      if (href && href.startsWith('#')) {
        rightMap.set(href.slice(1), link);
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const id = entry.target.id;
          const activeLeft = leftMap.get(id);
          if (activeLeft) {
            for (const link of tocLinks) link.classList.remove('is-active');
            activeLeft.classList.add('is-active');
          }
          const activeRight = rightMap.get(id);
          if (activeRight) {
            for (const link of outlineLinks) link.classList.remove('is-active');
            activeRight.classList.add('is-active');
          }
        }
      },
      { rootMargin: '-18% 0px -68% 0px', threshold: 0 },
    );

    for (const target of observedTargets) {
      observer.observe(target);
    }
  }
})();
