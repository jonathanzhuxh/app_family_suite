/**
 * Full-domain Markdown exporter for Family Suite.
 * Uses canonical English-code -> Chinese-label mappings from family-enums.js.
 */
import {
  ACCOUNT_TYPE_SHORT, formatMinorMoney, HEALTH_RECORD_TYPE_LABELS, labelFor,
  minorScaleFor, OUTING_COST_LABELS, OUTING_ENV_LABELS, TASK_CATEGORY_LABELS,
  TASK_STATUS_LABELS, TX_KIND_LABELS, VAULT_CATEGORY_LABELS, WEATHER_KIND_LABELS,
  WISHLIST_CATEGORY_LABELS, WISHLIST_STATUS_LABELS,
} from './family-enums.js?v=53';
import {
  buildFilename, EXPORT_DOMAIN_LABELS, fetchDomainBundle, replayEntityBuckets,
  replayFinance, replayStorage, resolveDomains, resolveVaultExportRows,
} from './family-export.js?v=53';

const mdCell = (val) => (val == null ? '' : String(val).replace(/\|/g, '／').replace(/\r?\n/g, ' ').trim());
const memberLabel = (code, contents) => (!code ? '' : (code === 'family' ? '全家' : (code === 'import' ? '历史导入' : (contents?.members?.[code]?.username || code))));
const makeTable = (headers, rows) => (rows.length
  ? [`| ${headers.map(mdCell).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`)].join('\n')
  : '');

function cmpTuple(a, b) {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}

function computeFinanceSummary(fin) {
  const fxRateMap = new Map(fin.fx_rates.map((fx) => [fx.currency, Number(fx.to_sgd)]));
  const fxScaleMap = new Map(fin.fx_rates.map((fx) => [fx.currency, Number(fx.minor_scale || 100)]));
  const catMap = new Map(fin.categories.map((c) => [c.id, c]));
  const accMap = new Map(fin.accounts.map((a) => [a.id, a]));
  const cpKey = (tx) => [tx.tx_date || '', tx.tx_time || '00:00', tx.updated_at || '', String(tx.id)];

  const latestCp = new Map();
  for (const tx of fin.transactions) {
    if (tx.kind !== 'balance_update') continue;
    const prev = latestCp.get(tx.account_id), key = cpKey(tx);
    if (!prev || cmpTuple(key, prev.key) > 0) {
      latestCp.set(tx.account_id, { key, cp_amount_minor: Math.round(Number(tx.amount_minor || 0)), cp_date: tx.tx_date || '' });
    }
  }
  const deltas = new Map(fin.accounts.map((a) => [a.id, 0]));
  const afterCp = (tx, cp) => !cp || cmpTuple(cpKey(tx), cp.key) > 0;
  for (const tx of fin.transactions) {
    if (!['income', 'expense', 'transfer'].includes(tx.kind)) continue;
    const amt = Math.round(Number(tx.amount_minor || 0));
    if (tx.kind === 'transfer' && tx.account_id === tx.to_account_id) continue;
    if (deltas.has(tx.account_id) && afterCp(tx, latestCp.get(tx.account_id))) {
      deltas.set(tx.account_id, deltas.get(tx.account_id) + (tx.kind === 'income' ? amt : -amt));
    }
    if (tx.kind === 'transfer' && tx.to_account_id && deltas.has(tx.to_account_id) && afterCp(tx, latestCp.get(tx.to_account_id))) {
      deltas.set(tx.to_account_id, deltas.get(tx.to_account_id) + (tx.to_amount_minor != null ? Math.round(Number(tx.to_amount_minor)) : amt));
    }
  }

  const balances = [...fin.accounts]
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.name).localeCompare(String(b.name)))
    .map((a) => {
      const cp = latestCp.get(a.id);
      const balanceMinor = (cp ? cp.cp_amount_minor : 0) + (deltas.get(a.id) || 0);
      const rate = fxRateMap.get(a.currency);
      const balanceSgdMinor = rate != null ? Math.round((balanceMinor / minorScaleFor(a.currency, fxScaleMap)) * rate * 100) : null;
      return { ...a, balanceMinor, balanceSgdMinor, last_calibrated_date: cp ? cp.cp_date : '' };
    });

  const monthlyMap = new Map();
  for (const tx of fin.transactions) {
    if (!['income', 'expense'].includes(tx.kind) || Number(tx.include_in_stats ?? 1) !== 1) continue;
    const ym = String(tx.tx_date || '').slice(0, 7);
    if (!ym) continue;
    const cur = monthlyMap.get(ym) || { year_month: ym, incomeMinor: 0, expenseMinor: 0, tx_count: 0 };
    const rate = tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : fxRateMap.get(tx.currency);
    if (rate != null) {
      const sgdMinor = Math.round((Number(tx.amount_minor || 0) / minorScaleFor(tx.currency, fxScaleMap)) * rate * 100);
      cur[tx.kind === 'income' ? 'incomeMinor' : 'expenseMinor'] += sgdMinor;
    }
    cur.tx_count += 1;
    monthlyMap.set(ym, cur);
  }
  const monthly = [...monthlyMap.values()].map((m) => ({ ...m, netMinor: m.incomeMinor - m.expenseMinor })).sort((a, b) => b.year_month.localeCompare(a.year_month));
  return { balances, monthly, catMap, accMap, fxRateMap, fxScaleMap };
}

function renderFinanceMarkdown(fin, contents, secNo) {
  const { balances, monthly, catMap, accMap, fxRateMap, fxScaleMap } = computeFinanceSummary(fin);
  const activeBalances = balances.filter((b) => !b.archived);
  const netWorthMinor = activeBalances.reduce((s, b) => s + (b.balanceSgdMinor || 0), 0);
  const txs = [...fin.transactions].sort((a, b) => `${b.tx_date || ''} ${b.tx_time || '00:00'} ${b.id}`.localeCompare(`${a.tx_date || ''} ${a.tx_time || '00:00'} ${a.id}`));
  const lines = [
    `## ${secNo}. ${EXPORT_DOMAIN_LABELS.finance}`, '',
    `- 活跃账户数：${activeBalances.length}（总账户 ${balances.length}），折合净资产：**${formatMinorMoney(netWorthMinor, 'SGD')}**`,
    `- 分类数：${fin.categories.length}，流水记录数：${fin.transactions.length}`, '',
    '### 账户实时余额汇总', '',
    balances.length ? makeTable(
      ['账户', '归属', '类型', '币种', '原币余额', '折合 SGD', '状态', '最近校准日'],
      balances.map((b) => [b.name, memberLabel(b.owner, contents), labelFor(ACCOUNT_TYPE_SHORT, b.account_type), b.currency, formatMinorMoney(b.balanceMinor, b.currency, { showSymbol: false, fxScaleMap }), b.balanceSgdMinor != null ? formatMinorMoney(b.balanceSgdMinor, 'SGD', { showSymbol: false }) : '—', b.archived ? '已归档' : '启用', b.last_calibrated_date || '—']),
    ) : '暂无账户记录。', '',
    '### 月度收支概览（SGD）', '',
    monthly.length ? makeTable(
      ['月份', '收入（SGD）', '支出（SGD）', '净结余（SGD）', '笔数'],
      monthly.map((m) => [m.year_month, formatMinorMoney(m.incomeMinor, 'SGD', { showSymbol: false }), formatMinorMoney(m.expenseMinor, 'SGD', { showSymbol: false }), formatMinorMoney(m.netMinor, 'SGD', { showSymbol: false }), String(m.tx_count)]),
    ) : '暂无月度收支统计。', '',
    '### 交易明细', '',
    txs.length ? makeTable(
      ['日期', '时间', '类型', '分类', '账户', '转入账户', '金额', '币种', '折合 SGD', '成员', '备注'],
      txs.map((tx) => {
        const cat = tx.category_id ? catMap.get(tx.category_id) : null;
        const rate = tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : fxRateMap.get(tx.currency);
        const sgdMinor = rate != null ? Math.round((Number(tx.amount_minor || 0) / minorScaleFor(tx.currency, fxScaleMap)) * rate * 100) : null;
        return [
          tx.tx_date || '', tx.tx_time || '00:00', labelFor(TX_KIND_LABELS, tx.kind), cat ? `${cat.group_name}/${cat.name}` : '',
          accMap.get(tx.account_id)?.name || tx.account_id, tx.to_account_id ? (accMap.get(tx.to_account_id)?.name || tx.to_account_id) : '',
          formatMinorMoney(tx.amount_minor, tx.currency, { showSymbol: false, fxScaleMap }), tx.currency || '',
          sgdMinor != null ? formatMinorMoney(sgdMinor, 'SGD', { showSymbol: false }) : '—', memberLabel(tx.created_by || tx.updated_by, contents), tx.note || '',
        ];
      }),
    ) : '暂无交易流水。',
  ];
  return { section: lines.join('\n'), count: fin.transactions.length };
}

function renderStorageMarkdown(st, secNo) {
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.storage}`, ''];
  const lowItems = st.items.filter((it) => { const low = Number(it.low_threshold ?? 1); return Number.isFinite(low) && low > 0 && (Number(it.stock ?? 0) + Number(it.opened ?? 0)) <= low; });
  lines.push(`- 物品总数：${st.items.length}，分类数：${st.categories.length}，待补货：${lowItems.length}`, '');
  if (lowItems.length) {
    lines.push('### 待补货清单', '', makeTable(['物品名称', '分类', '库存', '拆封', '单位', '低库存阈值', '备注'],
      lowItems.map((it) => [it.name, it.category || '', String(it.stock ?? 0), String(it.opened ?? 0), it.unit || '', String(it.low_threshold ?? 1), it.note || ''])), '');
  }
  const byCat = new Map(st.categories.map((c) => [c, []]));
  for (const it of st.items) { const k = it.category || '未分类'; if (!byCat.has(k)) byCat.set(k, []); byCat.get(k).push(it); }
  if (!st.items.length) lines.push('暂无库存物品。');
  else for (const [cat, list] of byCat.entries()) {
    if (!list.length) continue;
    list.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'));
    lines.push(`### ${mdCell(cat)}（${list.length}）`, '', makeTable(['物品名称', '库存', '库存补充', '拆封', '拆封补充', '单位', '阈值', '备注'],
      list.map((it) => [it.name || '', String(it.stock ?? 0), it.stock_note || '', String(it.opened ?? 0), it.opened_note || '', it.unit || '', String(it.low_threshold ?? 1), it.note || ''])), '');
  }
  return { section: lines.join('\n').trimEnd(), count: st.items.length };
}

function renderHealthMarkdown(events, contents, secNo) {
  const buckets = replayEntityBuckets(events, new Set(['health_profile', 'measurement', 'medical']));
  const profiles = [...(buckets.health_profile?.values() || [])];
  const measurements = [...(buckets.measurement?.values() || [])].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const medical = [...(buckets.medical?.values() || [])].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.health}`, ''];
  if (profiles.length) lines.push('### 健康档案', '', makeTable(['成员', '键', '值'], profiles.map((p) => [memberLabel(p.member || 'J', contents), p.key || String(p.id).split(':').pop(), String(p.value ?? '')])), '');
  lines.push('### 身高体重记录', '', measurements.length ? makeTable(['日期', '成员', '身高 (cm)', '体重 (kg)', '备注'], measurements.map((m) => [m.record_date || '', memberLabel(m.member || 'J', contents), m.height_cm ?? '', m.weight_kg ?? '', m.note || ''])) : '暂无身高体重记录。', '');
  lines.push('### 就医与疫苗记录', '', medical.length ? makeTable(['日期', '成员', '类型', '项目', '诊所/医院', '备注'], medical.map((m) => [m.record_date || '', memberLabel(m.member || 'J', contents), labelFor(HEALTH_RECORD_TYPE_LABELS, m.record_type), m.item || '', m.clinic || '', m.note || ''])) : '暂无就医或疫苗记录。');
  return { section: lines.join('\n').trimEnd(), count: profiles.length + measurements.length + medical.length };
}

const simpleSection = (secNo, domain, rows, headers, mapFn, emptyText) => ({
  section: [`## ${secNo}. ${EXPORT_DOMAIN_LABELS[domain]}`, '', rows.length ? makeTable(headers, rows.map(mapFn)) : emptyText].join('\n'),
  count: rows.length,
});

export async function exportFamilyMarkdown(store, scope = 'all', { contents = null, onProgress, includeRawVaultIds = false, vaultFieldKey = null } = {}) {
  const domains = resolveDomains(scope);
  const bundle = await fetchDomainBundle(store, domains, onProgress);
  const vaultRows = await resolveVaultExportRows(bundle, domains, { includeRawVaultIds, vaultFieldKey });
  onProgress?.('正在生成 Markdown 备份文档…');
  const exportedAt = new Date().toISOString();
  const title = scope === 'all' ? 'Family Suite 全量数据备份' : `${EXPORT_DOMAIN_LABELS[scope] || scope} 数据备份`;
  const srcText = bundle.source === 'remote' ? '云端最新数据' : (bundle.source === 'cache' ? '本机离线缓存' : '云端与本机缓存混合');
  const vaultNote = domains.includes('vault') ? (includeRawVaultIds ? ' · 证照号码：明文' : ' · 证照号码：已脱敏') : '';
  const frontmatter = ['---', `title: ${title}`, `scope: ${scope}`, `exported_at: ${exportedAt}`, `source: ${bundle.source}`, '---', '', `# ${title}`, '', `> 导出时间：${exportedAt} · 数据来源：${srcText}${vaultNote}`, ''];
  const bucketList = (d, ent) => [...(replayEntityBuckets(bundle.data[d].events, new Set([ent]))[ent]?.values() || [])];

  const sections = [], counts = {};
  domains.forEach((domain, idx) => {
    const secNo = idx + 1;
    let res;
    if (domain === 'finance') res = renderFinanceMarkdown(replayFinance(bundle.data.finance.config, bundle.data.finance.events), contents, secNo);
    else if (domain === 'storage') res = renderStorageMarkdown(replayStorage(bundle.data.storage.config, bundle.data.storage.events), secNo);
    else if (domain === 'health') res = renderHealthMarkdown(bundle.data.health.events, contents, secNo);
    else if (domain === 'vault') res = simpleSection(secNo, 'vault', [...vaultRows].sort((a, b) => (a.category || '').localeCompare(b.category || '') || (a.expiry_date || '9999').localeCompare(b.expiry_date || '9999')), ['分类', '成员', '名称', '号码', '到期日', '备注'], (r) => [labelFor(VAULT_CATEGORY_LABELS, r.category), memberLabel(r.member || 'family', contents), r.title || '', r.exportIdentifier, r.expiry_date || '', r.note || ''], '暂无证件、银行卡或合同记录。');
    else if (domain === 'weather') res = simpleSection(secNo, 'weather', bucketList('weather', 'weather').sort((a, b) => (b.record_date || '').localeCompare(a.record_date || '')), ['日期', '成员', '类型', '星星', '标题', '状态', '销案说明', '销案日期', '备注'], (r) => [r.record_date || '', memberLabel(r.member || 'J', contents), labelFor(WEATHER_KIND_LABELS, r.kind), r.kind === 'sunny' ? String(Number(r.points ?? 1)) : '—', r.title || '', r.kind === 'sunny' ? '已记录' : (r.resolved ? '已销案' : '待销案'), r.resolve_note || '', r.resolved_date || '', r.note || ''], '暂无晴雨记录。');
    else if (domain === 'wishlist') res = simpleSection(secNo, 'wishlist', bucketList('wishlist', 'wish').sort((a, b) => (a.status || 'open').localeCompare(b.status || 'open') || (b.updated_at || '').localeCompare(a.updated_at || '')), ['状态', '分类', '提出人', '心愿内容', '完成日期', '地点/链接', '备注'], (r) => [labelFor(WISHLIST_STATUS_LABELS, r.status || 'open'), labelFor(WISHLIST_CATEGORY_LABELS, r.category), memberLabel(r.member || 'family', contents), r.title || '', r.completed_date || '', r.location_url || '', r.note || ''], '暂无心愿记录。');
    else if (domain === 'outings') res = simpleSection(secNo, 'outings', bucketList('outings', 'outing').sort((a, b) => Number(b.rating ?? 4) - Number(a.rating ?? 4) || (b.last_visited || '').localeCompare(a.last_visited || '')), ['名称', '环境', '雨天友好', '费用', '星级', '区域/距离', '去过次数', '最近去过', '地图链接', '贴士'], (r) => [r.name || '', labelFor(OUTING_ENV_LABELS, r.environment || 'outdoor'), r.rain_friendly ? '是' : '否', labelFor(OUTING_COST_LABELS, r.cost_type || 'free'), `${Number(r.rating ?? 4)} 星`, r.area || '', String(Number(r.visit_count ?? 1)), r.last_visited || '', r.map_url || '', r.note || ''], '暂无溜娃去处记录。');
    else if (domain === 'tasks') res = simpleSection(secNo, 'tasks', bucketList('tasks', 'task').sort((a, b) => (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0) || (a.target_date || '9999').localeCompare(b.target_date || '9999')), ['状态', '标题', '分类', '目标日期', '完成日期', '备注'], (r) => [labelFor(TASK_STATUS_LABELS, r.status || 'todo'), r.title || '', labelFor(TASK_CATEGORY_LABELS, r.category), r.target_date || '', r.completed_date || '', r.note || ''], '暂无任务记录。');
    else if (domain === 'journal') res = simpleSection(secNo, 'journal', bucketList('journal', 'journal').sort((a, b) => (b.record_date || '').localeCompare(a.record_date || '')), ['日期', '归属', '标题', '内容'], (r) => [r.record_date || '', memberLabel(r.member || 'family', contents), r.title || '', r.content || ''], '暂无日志记录。');
    if (res) { sections.push(res.section); counts[domain] = res.count; }
  });

  const markdown = [...frontmatter, sections.join('\n\n'), ''].join('\n');
  return { filename: buildFilename(scope, 'md'), blob: new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), summary: { scope, domains, source: bundle.source, fallbackDomains: bundle.fallbackDomains, counts } };
}
