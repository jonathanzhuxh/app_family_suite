import { bootstrapSuiteModule } from '/shared/suite-bootstrap.js?v=38';
import { createToastController, el, escapeHtml } from '/shared/family-ui.js?v=38';
import {
  CHANGELOG_RELEASES, KID_GUIDE_CARDS, KID_SAFETY_TIPS, PARENT_FAQS, PARENT_MODULE_GUIDES,
} from './guide-data.js?v=38';

const toast = createToastController('toast');
const state = {
  ctx: null,
  tab: 'modules',
  search: '',
  previewKid: false,
};

function renderKidView() {
  const root = el('guide-kid-view');
  if (!root) return;
  const cardsHtml = KID_GUIDE_CARDS.map((c) => `
    <article class="fam-card kid-guide-card">
      <div class="kid-card-head">
        <span class="fam-card-icon fam-icon-${escapeHtml(c.slug)}" aria-hidden="true">${escapeHtml(c.title.slice(0, 1))}</span>
        <div>
          <h2 class="kid-card-title">${escapeHtml(c.title)}</h2>
          <span class="fam-badge fam-badge-accent">${escapeHtml(c.badge)}</span>
        </div>
      </div>
      <p class="kid-card-summary">${escapeHtml(c.summary)}</p>
      <ol class="kid-steps">
        ${c.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
      </ol>
      <p class="kid-tip">${escapeHtml(c.tip)}</p>
      <div class="kid-card-foot">
        <a class="fam-btn fam-btn-sm" href="${escapeHtml(c.path)}">打开 ${escapeHtml(c.title.split(' · ')[0])} →</a>
      </div>
    </article>`).join('');

  root.innerHTML = `
    <div class="fam-card kid-hero-card">
      <h2 class="kid-hero-title">你好呀，小朋友！欢迎来到 Family Suite</h2>
      <p class="kid-hero-sub">这里有 4 个你可以随时打开的小工具，一起来看看怎么玩吧：</p>
    </div>
    <div class="kid-grid">${cardsHtml}</div>
    <section class="fam-card kid-tips-card" aria-label="小管家约定">
      <h3 class="fam-section-title">小管家约定</h3>
      <ul class="kid-tips-list">
        ${KID_SAFETY_TIPS.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
      </ul>
    </section>`;
}

function renderParentModules() {
  const q = state.search.trim().toLowerCase();
  const list = PARENT_MODULE_GUIDES.filter((m) => {
    if (!q) return true;
    return `${m.title} ${m.group} ${m.summary} ${m.tip} ${m.actions.join(' ')}`.toLowerCase().includes(q);
  });
  if (!list.length) return '<div class="fam-card fam-empty">没有找到匹配的模块指南</div>';
  return `<div class="guide-mod-grid">${list.map((m) => `
    <article class="fam-card guide-mod-card">
      <div class="guide-mod-head">
        <div>
          <h2 class="guide-mod-title">${escapeHtml(m.title)}</h2>
          <span class="fam-badge">${escapeHtml(m.group)}</span>
        </div>
        <a class="fam-btn fam-btn-sm" href="${escapeHtml(m.path)}">打开 →</a>
      </div>
      <p class="guide-mod-summary">${escapeHtml(m.summary)}</p>
      <ul class="guide-mod-actions">
        ${m.actions.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}
      </ul>
      <p class="guide-mod-tip">${escapeHtml(m.tip)}</p>
    </article>`).join('')}</div>`;
}

function renderParentFaq() {
  return `<div class="guide-faq-list">${PARENT_FAQS.map((item, idx) => `
    <details class="fam-card guide-faq-item"${idx === 0 ? ' open' : ''}>
      <summary class="guide-faq-q">${escapeHtml(item.q)}</summary>
      <p class="guide-faq-a">${escapeHtml(item.a)}</p>
    </details>`).join('')}</div>`;
}

function renderChangelog() {
  return `<div class="guide-changelog-list">${CHANGELOG_RELEASES.map((rel) => `
    <article class="fam-card guide-rel-card">
      <div class="guide-rel-head">
        <span class="fam-badge fam-badge-accent fam-mono">${escapeHtml(rel.version)}</span>
        <span class="fam-muted fam-mono">${escapeHtml(rel.date)}</span>
      </div>
      <h2 class="guide-rel-title">${escapeHtml(rel.title)}</h2>
      <ul class="guide-rel-items">
        ${rel.items.map((it) => `<li>${escapeHtml(it)}</li>`).join('')}
      </ul>
    </article>`).join('')}</div>`;
}

function render() {
  if (!state.ctx) return;
  const showKid = state.ctx.isChild || state.previewKid;
  el('guideSubnav').hidden = showKid;
  el('parent-preview-bar').classList.toggle('hidden', state.ctx.isChild);
  el('guide-kid-view').classList.toggle('hidden', !showKid);
  el('guide-parent-view').classList.toggle('hidden', showKid);

  if (!state.ctx.isChild) {
    el('preview-bar-text').textContent = state.previewKid
      ? '正在预览小朋友（Jerry）视角的使用指南'
      : '当前为家长完整版使用指南（可切换预览小朋友视角）';
    el('toggle-kid-preview').textContent = state.previewKid ? '返回家长完整版' : '预览小朋友视角';
  }

  if (showKid) {
    renderKidView();
    return;
  }

  document.querySelectorAll('#guide-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.tab === state.tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });

  el('guide-search-bar').classList.toggle('hidden', state.tab !== 'modules');
  const contentEl = el('guide-content');
  if (state.tab === 'faq') contentEl.innerHTML = renderParentFaq();
  else if (state.tab === 'changelog') contentEl.innerHTML = renderChangelog();
  else contentEl.innerHTML = renderParentModules();
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'guide',
    title: 'Guide',
    parentOnly: false,
    onSync: () => toast('使用指南随应用离线内置，无需手动同步'),
  });
  if (!state.ctx) return;

  state.ctx.setSyncStatus('ok', '离线就绪');

  document.querySelectorAll('#guide-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      render();
    });
  });
  el('guide-search')?.addEventListener('input', (e) => {
    state.search = e.target.value || '';
    render();
  });
  el('toggle-kid-preview')?.addEventListener('click', () => {
    state.previewKid = !state.previewKid;
    render();
  });

  render();
}

init();
