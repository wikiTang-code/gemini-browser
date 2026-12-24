// Pure DOM helpers for gemini.google.com (both English and Chinese UI).
// GEMINI_DOM_SOURCE is evaluated inside the browser page via CDP.

export const GEMINI_ORIGIN = 'https://gemini.google.com'
export const GEMINI_AGENT_URL = 'https://gemini.google.com/agent'
export const GEMINI_NOTEBOOKS_CREATE_URL = 'https://gemini.google.com/notebooks/create'
export const GEMINI_SCHEDULED_URL = 'https://gemini.google.com/scheduled'
export const GEMINI_CUSTOMIZE_URL = 'https://gemini.google.com/customize'
export const GEMINI_LIBRARY_URL = 'https://gemini.google.com/library'
export const NOTEBOOKLM_URL = 'https://notebooklm.google.com/'

export function parseGeminiChatIdFromUrl(url) {
  const s = String(url || '').trim()
  if (!s) return ''
  try {
    const u = new URL(s, GEMINI_ORIGIN)
    if (!/gemini\.google\.com$/i.test(u.hostname)) return ''
    const m = u.pathname.match(/\/app\/([a-zA-Z0-9_-]{6,})/i)
    return m ? m[1] : ''
  } catch {
    return ''
  }
}

export function pageViewFromUrl(url) {
  const notebookId = parseGeminiNotebookIdFromUrl(url)
  if (notebookId) return { mode: 'notebook', sessionId: '', notebookId }
  const s = String(url || '').trim()
  if (!s) return { mode: '', sessionId: '', notebookId: '' }
  try {
    const u = new URL(s, GEMINI_ORIGIN)
    if (!/gemini\.google\.com$/i.test(u.hostname)) return { mode: '', sessionId: '', notebookId: '' }
    if (/\/agent(?:\/|$)/i.test(u.pathname)) return { mode: 'agent', sessionId: '', notebookId: '' }
    return { mode: 'chat', sessionId: parseGeminiChatIdFromUrl(s), notebookId: '' }
  } catch {
    return { mode: '', sessionId: '', notebookId: '' }
  }
}

export function parseGeminiNotebookIdFromUrl(url) {
  const s = String(url || '').trim()
  if (!s) return ''
  try {
    const u = new URL(s, GEMINI_ORIGIN)
    if (!/gemini\.google\.com$/i.test(u.hostname)) return ''
    const m = u.pathname.match(/\/notebook\/([a-f0-9-]{8,})/i)
    return m ? m[1] : ''
  } catch {
    return ''
  }
}

export function buildGeminiChatUrl(sessionId) {
  const clean = String(sessionId || '').trim()
  if (!clean) return `${GEMINI_ORIGIN}/app`
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(clean)) return `${GEMINI_ORIGIN}/app`
  return `${GEMINI_ORIGIN}/app/${clean}`
}

export function buildGeminiNotebookUrl(notebookId) {
  const clean = String(notebookId || '').trim()
  if (!clean || !/^[a-f0-9-]{8,64}$/i.test(clean)) return GEMINI_NOTEBOOKS_CREATE_URL
  return `${GEMINI_ORIGIN}/notebook/${clean}`
}

export function sanitizeUserQueryText(raw) {
  let text = String(raw || '').replace(/\u00a0/g, ' ').replace(/\r\n/g, '\n').trim()
  text = text.replace(/^(?:你说|You said)\s+/i, '').trim()
  const parts = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  if (parts.length === 2 && parts[0] === parts[1]) {
    return parts[0]
  }
  return text
}

export function classifyGeminiPage(page) {
  if (!page || typeof page !== 'object') return null
  const href = String(page.href || '')
  const title = String(page.title || '')
  const errCode = String(page.errCode || '')
  let host = ''
  try {
    host = new URL(href).host
  } catch {}
  if (errCode || href.startsWith('chrome-error://') || /无法访问此网站|can.t be reached|ERR_[A-Z_]+/.test(title)) {
    return `页面 ${host || title || 'gemini.google.com'} 无法连接${errCode ? `（${errCode}）` : ''}，请检查本机代理是否开启，或在 ~/.config/orca-gemini-browser/config.json 中设置 proxyServer。`
  }
  if (/sorry\/index|recaptcha|challenge/i.test(href)) {
    return 'Google 触发了安全验证/人机校验，请回到电脑端使用「🔐 登录」人工完成验证。'
  }
  return null
}

// Script injected into gemini.google.com via Runtime.evaluate
export const GEMINI_DOM_SOURCE = `
function cleanText(raw) {
  return String(raw || '').replace(/\\u00a0/g, ' ').replace(/\\r\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
}

function cleanUserQueryText(raw) {
  let text = cleanText(raw);
  text = text.replace(/^(?:你说|You said)\\s+/i, '').trim();
  const parts = text.split(/\\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2 && parts[0] === parts[1]) {
    return parts[0];
  }
  return text;
}

function findEditor(doc) {
  const selectors = [
    'rich-textarea .ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    'rich-textarea [contenteditable="true"]',
    'div[aria-label="问问 Gemini"]',
    'div[aria-label="为 Gemini 输入提示"]',
    'div[aria-label*="Ask Gemini" i]',
    'div[aria-label*="Enter a prompt" i]',
    '[role="textbox"][contenteditable="true"]',
    'textarea[aria-label*="Gemini" i]',
    'textarea[aria-label*="prompt" i]',
    'textarea[aria-label*="提示" i]',
  ];
  for (const sel of selectors) {
    const el = doc.querySelector(sel);
    if (el) return el;
  }
  return null;
}

function findSignInGate(doc) {
  const href = String((doc.location && doc.location.href) || '');
  if (/accounts\\.google\\.com|consent\\.google\\.com/i.test(href)) return true;
  const loginLinks = doc.querySelectorAll(
    'a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/v3/signin"], button[data-action="sign-in"], [data-test-id="sidenav-error-action-link"], [data-test-id="mode-picker-sign-in-button"]'
  );
  for (const el of loginLinks) {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r && r.width > 0 && r.height > 0) return true;
  }
  return false;
}

function extractAccountEmail(doc) {
  const nodes = doc.querySelectorAll('a[aria-label*="@"], button[aria-label*="@"], [aria-label*="Google Account"], [aria-label*="Google 账号"], [aria-label*="Google 账户"]');
  for (const n of nodes) {
    const lbl = String(n.getAttribute('aria-label') || '');
    const m = lbl.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i);
    if (m) return m[0];
  }
  return '';
}

function isLoggedInDom(doc) {
  const href = String((doc.location && doc.location.href) || '');
  if (!/gemini\\.google\\.com/i.test(href)) return false;
  if (findSignInGate(doc)) return false;
  const email = extractAccountEmail(doc);
  if (email) return true;
  if (doc.querySelector('a[href*="SignOutOptions"], img[src*="googleusercontent.com"]')) return true;
  return false;
}

function isGeneratingDom(doc) {
  const stopSelectors = [
    'button[aria-label*="Stop response" i]',
    'button[aria-label*="Stop generating" i]',
    'button[aria-label*="停止回答"]',
    'button[aria-label*="停止生成"]',
    'button[aria-label="Stop" i]',
    'button[aria-label="停止"]',
    'button.stop-button',
    'mat-icon[fonticon="stop"]',
    'mat-icon[data-mat-icon-name="stop"]',
    'model-response[aria-busy="true"]',
    '.loading-indicator[aria-hidden="false"]',
  ];
  for (const sel of stopSelectors) {
    const el = doc.querySelector(sel);
    if (el) {
      const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!r || (r.width > 0 && r.height > 0)) return true;
    }
  }
  return false;
}

function findModelButton(doc) {
  const selectors = [
    'button[data-test-id="bard-mode-menu-button"]',
    'bard-mode-switcher button',
    'button[aria-label*="模式选择"]',
    'button[aria-label*="mode picker" i]',
    'button[aria-label*="model" i]',
  ];
  for (const sel of selectors) {
    const btn = doc.querySelector(sel);
    if (btn) {
      const r = btn.getBoundingClientRect ? btn.getBoundingClientRect() : null;
      if (!r || (r.width > 0 && r.height > 0)) return btn;
    }
  }
  return null;
}

function getCurrentModelDom(doc) {
  const btn = findModelButton(doc);
  if (!btn) return '';
  return cleanText(btn.textContent || '').replace(/\\s+/g, ' ').slice(0, 60);
}

function openModelMenuDom(doc) {
  const btn = findModelButton(doc);
  if (!btn) return false;
  btn.click();
  return true;
}

function listModelOptionsDom(doc) {
  const items = doc.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"], [role="option"], [data-test-id^="bard-mode-option-"]');
  const out = [];
  const seen = new Set();
  for (const el of items) {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r && (r.width === 0 || r.height === 0)) continue;
    const raw = cleanText(el.textContent || '').replace(/\\s+/g, ' ');
    if (!raw || /登录|sign in/i.test(raw)) continue;
    const parts = raw.split(' ');
    const label = parts[0] || raw;
    if (seen.has(raw)) continue;
    seen.add(raw);
    const active = el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true';
    const testId = el.getAttribute('data-test-id') || '';
    out.push({
      id: testId && !testId.endsWith('-') ? testId : label,
      label: raw.length > 36 ? raw.slice(0, 36) : raw,
      description: parts.slice(1).join(' '),
      active,
    });
  }
  return out;
}

function selectModelOptionDom(doc, target) {
  const q = String(target || '').trim().toLowerCase();
  if (!q) return { ok: false, error: '模型名称不能为空' };
  const items = doc.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"], [role="option"], [data-test-id^="bard-mode-option-"]');
  let chosen = null;
  for (const el of items) {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r && (r.width === 0 || r.height === 0)) continue;
    const raw = cleanText(el.textContent || '').replace(/\\s+/g, ' ');
    if (!raw || /登录|sign in/i.test(raw)) continue;
    const testId = String(el.getAttribute('data-test-id') || '').toLowerCase();
    const hay = (raw + ' ' + testId).toLowerCase();
    if (hay === q || hay.includes(q)) {
      chosen = { el, raw };
      break;
    }
  }
  if (!chosen) {
    return { ok: false, error: '未找到匹配的模型选项：' + target };
  }
  chosen.el.click();
  return { ok: true, selected: chosen.raw };
}

function closeMenusDom(doc) {
  try {
    doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    if (doc.activeElement && doc.activeElement.blur) doc.activeElement.blur();
  } catch {}
}

function extractNotebooksDom(doc) {
  const seen = new Set();
  const out = [];
  const currentPath = String((doc.location && doc.location.pathname) || '');
  const activeMatch = currentPath.match(/\\/notebook\\/([a-f0-9-]{8,})/i);
  const activeId = activeMatch ? activeMatch[1] : '';

  const links = doc.querySelectorAll('a[href*="/notebook/"]');
  for (const a of links) {
    const href = String(a.getAttribute('href') || '');
    const m = href.match(/\\/notebook\\/([a-f0-9-]{8,})/i);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const title = cleanText(a.getAttribute('aria-label') || a.textContent || '').replace(/\\s+/g, ' ').slice(0, 120) || '未命名笔记本';
    out.push({
      notebookId: id,
      title,
      active: id === activeId,
    });
  }
  return out;
}

function extractSessionsDom(doc) {
  const seen = new Set();
  const out = [];
  const currentPath = String((doc.location && doc.location.pathname) || '');
  const activeMatch = currentPath.match(/\\/app\\/([a-zA-Z0-9_-]{6,})/i);
  const activeId = activeMatch ? activeMatch[1] : '';

  const links = doc.querySelectorAll(
    'a[href*="/app/"], [data-test-id="conversation"] a, [data-test-id^="conversation-"] a, conversations-list a'
  );
  for (const a of links) {
    const href = String(a.getAttribute('href') || '');
    if (/accounts\\.google\\.com|ServiceLogin/i.test(href)) continue;
    const m = href.match(/\\/app\\/([a-zA-Z0-9_-]{6,})/i);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const titleEl = a.querySelector('.conversation-title, [data-test-id="conversation-title"]') || a;
    const title = cleanText(titleEl.textContent || '').replace(/\\s+/g, ' ').slice(0, 120) || '新对话';
    out.push({
      sessionId: id,
      title,
      active: id === activeId,
    });
  }
  return { activeId, sessions: out };
}

function openChatMoreMenuDom(doc, sessionId, chatTitle) {
  const sid = String(sessionId || '').trim();
  const title = String(chatTitle || '').trim();
  let anchor = null;
  if (sid) {
    anchor = doc.querySelector('a[href*="/app/' + sid + '"]');
  }
  if (!anchor && title) {
    const all = doc.querySelectorAll('a[href*="/app/"]');
    for (const a of all) {
      if (cleanText(a.textContent || '').includes(title)) { anchor = a; break; }
    }
  }
  if (!anchor) return { ok: false, error: '未在侧栏找到该对话：' + (title || sid) };

  const container = anchor.parentElement;
  let btn = container && container.querySelector('button[aria-label*="更多选项"], button[aria-label*="More options" i]');
  if (!btn && container && container.parentElement) {
    btn = container.parentElement.querySelector('button[aria-label*="更多选项"], button[aria-label*="More options" i]');
  }
  if (!btn) return { ok: false, error: '未能找到该对话的“更多选项”按钮' };
  btn.click();
  return { ok: true };
}

function clickMenuItemByPatternDom(doc, patternSource) {
  const re = new RegExp(patternSource, 'i');
  const items = doc.querySelectorAll('[role="menuitem"], .mat-mdc-menu-item, gem-menu-item, [role="option"]');
  for (const el of items) {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (r && (r.width === 0 || r.height === 0)) continue;
    const text = cleanText(el.textContent || '').replace(/\\s+/g, ' ');
    const aria = String(el.getAttribute('aria-label') || '');
    if (re.test(text) || re.test(aria)) {
      el.click();
      return { ok: true, text };
    }
  }
  return { ok: false, error: '未找到匹配菜单项: ' + patternSource };
}

function fillNotebookNameDom(doc, name) {
  const input = doc.querySelector('input[aria-label="笔记本名称"], input[aria-label*="Notebook name" i], input[placeholder*="笔记本"], input[placeholder*="notebook" i]');
  if (!input) return { ok: false, error: '未找到笔记本名称输入框' };
  input.focus();
  input.value = String(name || '');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
}

function extractMediaFromNode(node) {
  const media = [];
  const seen = new Set();
  const imgs = node.querySelectorAll('img');
  for (const img of imgs) {
    const src = String(img.currentSrc || img.getAttribute('src') || '').trim();
    if (!src || src.startsWith('data:image/svg') || seen.has(src)) continue;
    const w = Number(img.naturalWidth || img.width || 0);
    const h = Number(img.naturalHeight || img.height || 0);
    if ((w > 0 && w < 80) || (h > 0 && h < 80)) continue;
    if (/avatar|profile|favicon|emoji/i.test(String(img.className || '') + ' ' + String(img.alt || ''))) continue;
    seen.add(src);
    media.push({ kind: 'image', src, alt: cleanText(img.alt || '').slice(0, 80) });
  }
  const videos = node.querySelectorAll('video');
  for (const v of videos) {
    const srcEl = v.querySelector('source');
    const src = String(v.currentSrc || v.getAttribute('src') || (srcEl && srcEl.getAttribute('src')) || '').trim();
    if (!src || seen.has(src)) continue;
    seen.add(src);
    media.push({ kind: 'video', src, alt: cleanText(v.getAttribute('aria-label') || '生成的视频').slice(0, 80) });
  }
  return media;
}

function extractResponseText(node) {
  const preferred =
    node.querySelector('message-content.model-response-text .markdown') ||
    node.querySelector('message-content .markdown') ||
    node.querySelector('.response-content .markdown') ||
    node.querySelector('message-content') ||
    node.querySelector('.markdown') ||
    node;

  const clone = preferred.cloneNode(true);
  const removeSels = [
    'button',
    'mat-icon',
    '.code-block-decoration',
    '.response-container-footer',
    '.model-thoughts',
    'model-thoughts',
    '[data-test-id="thoughts-container"]',
    '.visually-hidden',
    '.cdk-visually-hidden',
  ];
  for (const sel of removeSels) {
    clone.querySelectorAll(sel).forEach((el) => el.remove());
  }
  clone.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    const txt = (code ? code.textContent : pre.textContent) || '';
    const langMatch = code ? String(code.className || '').match(/language-([a-z0-9_+-]+)/i) : null;
    const lang = langMatch ? langMatch[1] : '';
    pre.textContent = '\\n\`\`\`' + lang + '\\n' + txt.replace(/^\\n+|\\n+$/g, '') + '\\n\`\`\`\\n';
  });
  return cleanText(clone.innerText || clone.textContent || '');
}

function extractMessagesDom(doc) {
  const out = [];
  const generating = isGeneratingDom(doc);
  const turns = doc.querySelectorAll('user-query, model-response');
  if (turns.length > 0) {
    turns.forEach((node, idx) => {
      const tag = node.tagName.toLowerCase();
      if (tag === 'user-query') {
        const qEl = node.querySelector('.query-text, .user-query-text, [data-test-id="user-query"]') || node;
        const text = cleanUserQueryText(qEl.innerText || qEl.textContent || '');
        if (text) out.push({ id: 'u-' + idx, role: 'user', content: text });
      } else {
        const text = extractResponseText(node);
        const media = extractMediaFromNode(node);
        const isLast = idx === turns.length - 1;
        out.push({
          id: 'a-' + idx,
          role: 'assistant',
          content: text,
          ...(media.length ? { media } : {}),
          isStreaming: Boolean(isLast && generating),
        });
      }
    });
    return out;
  }

  const fallbackNodes = doc.querySelectorAll('[data-test-id="user-query"], message-content.model-response-text, .response-content');
  fallbackNodes.forEach((node, idx) => {
    const isUser = node.matches('[data-test-id="user-query"]');
    const text = isUser ? cleanUserQueryText(node.innerText || node.textContent || '') : extractResponseText(node);
    const media = isUser ? [] : extractMediaFromNode(node);
    if (text || media.length) {
      out.push({
        id: (isUser ? 'u-' : 'a-') + idx,
        role: isUser ? 'user' : 'assistant',
        content: text,
        ...(media.length ? { media } : {}),
        isStreaming: Boolean(!isUser && idx === fallbackNodes.length - 1 && generating),
      });
    }
  });
  return out;
}

function focusEditorDom(doc, clearFirst) {
  const ed = findEditor(doc);
  if (!ed) return false;
  try { ed.scrollIntoView({ block: 'center' }); } catch {}
  ed.focus();
  if (clearFirst) {
    if (ed.tagName === 'TEXTAREA' || ed.tagName === 'INPUT') {
      ed.value = '';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const sel = doc.getSelection && doc.getSelection();
      if (sel) {
        const range = doc.createRange();
        range.selectNodeContents(ed);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      try { doc.execCommand('delete', false); } catch {}
      if (cleanText(ed.textContent || '')) {
        ed.textContent = '';
        ed.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  }
  return true;
}

function clickSendDom(doc) {
  const selectors = [
    'button[aria-label*="Send message" i]',
    'button[aria-label*="Send" i]',
    'button[aria-label*="发送"]',
    'button[aria-label*="提交"]',
    'button.send-button',
    'div[class*="send-button"] button',
    'form button[type="submit"]',
  ];
  for (const sel of selectors) {
    const btns = doc.querySelectorAll(sel);
    for (const btn of btns) {
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
      const lbl = String(btn.getAttribute('aria-label') || '');
      if (/stop|停止|microphone|麦克风/i.test(lbl)) continue;
      const r = btn.getBoundingClientRect ? btn.getBoundingClientRect() : null;
      if (r && r.width === 0 && r.height === 0) continue;
      btn.click();
      return true;
    }
  }
  return false;
}

function openSidebarIfCollapsedDom(doc) {
  const validChats = [...doc.querySelectorAll('a[href*="/app/"]')].some((a) => /\\/app\\/[a-zA-Z0-9_-]{6,}/i.test(String(a.getAttribute('href') || '')));
  if (!validChats) {
    const toggles = [
      'button[data-test-id="side-nav-menu-button"]',
      'button[aria-label*="Main menu" i]',
      'button[aria-label*="Expand menu" i]',
      'button[aria-label*="主菜单"]',
      'button[aria-label*="展开菜单"]',
    ];
    for (const sel of toggles) {
      const btn = doc.querySelector(sel);
      if (btn && btn.getAttribute('aria-expanded') !== 'true') {
        btn.click();
        return true;
      }
    }
  }
  // Ensure Notebooks accordion is expanded
  const nbToggle = doc.querySelector('button[aria-label*="展开/收起“笔记本”"], button[aria-label*="notebooks" i]');
  if (nbToggle && nbToggle.getAttribute('aria-expanded') === 'false') {
    nbToggle.click();
    return true;
  }
  return false;
}
`
