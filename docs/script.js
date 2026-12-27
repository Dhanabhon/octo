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
    writeStorage('octo-docs-lang', next);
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
    const next = theme === 'dark' ? 'dark' : 'light';
    root.dataset.theme = next;
    if (themeToggle) {
      themeToggle.setAttribute('aria-pressed', String(next === 'dark'));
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
      syncFrameTheme(frame, root.dataset.theme === 'dark' ? 'dark' : 'light');
    });
  }

  const savedLang = readStorage('octo-docs-lang');
  if (savedLang === 'en' || savedLang === 'th') {
    applyLang(savedLang);
  }

  const savedTheme = readStorage('octo-docs-theme');
  if (savedTheme === 'dark' || savedTheme === 'light') {
    applyTheme(savedTheme);
  } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    applyTheme('dark');
  } else {
    applyTheme('light');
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

  // Copy buttons
  const copyButtons = Array.from(document.querySelectorAll('[data-copy]'));
  for (const button of copyButtons) {
    button.addEventListener('click', async () => {
      const block = button.closest('.code-block');
      const codeEl = block ? block.querySelector('pre code') : null;
      if (!codeEl) {
        return;
      }

      const text = codeEl.textContent || '';
      const thSpan = button.querySelector('.lang-th');
      const enSpan = button.querySelector('.lang-en');

      const showCopied = () => {
        button.classList.add('is-copied');
        if (thSpan) thSpan.textContent = 'คัดลอกแล้ว';
        if (enSpan) enSpan.textContent = 'Copied';
        window.setTimeout(() => {
          button.classList.remove('is-copied');
          if (thSpan) thSpan.textContent = 'คัดลอก';
          if (enSpan) enSpan.textContent = 'Copy';
        }, 1600);
      };

      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          showCopied();
          return;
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
        showCopied();
      } catch {
        // Clipboard unavailable.
      }
    });
  }

  // Scroll-spy for active TOC item
  const sections = Array.from(document.querySelectorAll('main section[id]'));
  if ('IntersectionObserver' in window && sections.length > 0 && tocLinks.length > 0) {
    const linkById = new Map();
    for (const link of tocLinks) {
      const href = link.getAttribute('href');
      if (href && href.startsWith('#')) {
        linkById.set(href.slice(1), link);
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const activeLink = linkById.get(entry.target.id);
          if (!activeLink) {
            continue;
          }
          for (const link of tocLinks) {
            link.classList.remove('is-active');
          }
          activeLink.classList.add('is-active');
        }
      },
      { rootMargin: '-20% 0px -65% 0px', threshold: 0 },
    );

    for (const section of sections) {
      observer.observe(section);
    }
  }
})();
