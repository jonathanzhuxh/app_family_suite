/**
 * Full-domain (9 modules) Markdown exporter for Family Suite.
 * Uses canonical English-code -> Chinese-label mappings from family-enums.js
 * and exact integer minor-unit math. Masks Vault identifiers by default.
 */
import {
  ACCOUNT_TYPE_SHORT, formatMinorMoney, HEALTH_RECORD_TYPE_LABELS, labelFor,
  minorScaleFor, ORBIT_CITY_LABELS, ORBIT_SCHOOL_STATUS_LABELS, ORBIT_SCHOOL_TYPE_LABELS,
  TASK_CATEGORY_LABELS, TASK_STATUS_LABELS, TX_KIND_LABELS, VAULT_CATEGORY_LABELS,
  WEATHER_KIND_LABELS, WISHLIST_CATEGORY_LABELS, WISHLIST_STATUS_LABELS,
} from './family-enums.js?v=10';
import {
  buildFilename, EXPORT_DOMAIN_LABELS, fetchDomainBundle, formatVaultIdentifierForExport,
  replayEntityBuckets, replayFinance, replayStorage, resolveDomains,
} from './family-export.js?v=10';

function mdCell(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/\|/g, '／').replace(/\r?\n/g, ' ').trim();
}

function memberLabel(code, contents) {
  if (!code) return '';
  if (code === 'family') return '全家';
  if (code === 'import') return '历史导入';
  return contents?.members?.[code]?.username || code;
}

function makeTable(headers, rows) {
  if (!rows.length) return '';
  const head = `| ${headers.map(mdCell).join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`);
  return [head, sep, ...body].join('\n');
}

function computeFinanceSummary(fin) {
  const fxRateMap = new Map(fin.fx_rates.map((fx) => [fx.currency, Number(fx.to_sgd)]));
  const fxScaleMap = new Map(fin.fx_rates.map((fx) => [fx.currency, Number(fx.minor_scale || 100)]));
  const catMap = new Map(fin.categories.map((c) => [c.id, c]));
  const accMap = new Map(fin.accounts.map((a) => [a.id, a]));

  const latestCp = new Map();
  for (const tx of fin.transactions) {
    if (tx.kind !== 'balance_update') continue;
    const prev = latestCp.get(tx.account_id);
    const key = [tx.tx_date || '', tx.tx_time || '00:00', tx.updated_at || '', tx.id];
    const cmp = (a, b) => {
      for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
      }
      return 0;
    };
    if (!prev || cmp(key, prev.key) > 0) {
      latestCp.set(tx.account_id, {
        key,
        cp_amount_minor: Math.round(Number(tx.amount_minor || 0)),
        cp_date: tx.tx_date || '',
        cp_time: tx.tx_time || '00:00',
        cp_updated_at: tx.updated_at || '',
        cp_id: tx.id,
      });
    }
  }

  const deltas = new Map(fin.accounts.map((a) => [a.id, 0]));
  const afterCp = (tx, cp) => {
    if (!cp) return true;
    const td = tx.tx_date || '';
    const tt = tx.tx_time || '00:00';
    if (td > cp.cp_date) return true;
    if (td < cp.cp_date) return false;
    if (tt > cp.cp_time) return true;
    if (tt < cp.cp_time) return false;
    const tu = tx.updated_at || '';
    if (tu > cp.cp_updated_at) return true;
    if (tu < cp.cp_updated_at) return false;
    return String(tx.id) > String(cp.cp_id);
  };

  for (const tx of fin.transactions) {
    if (!['income', 'expense', 'transfer'].includes(tx.kind)) continue;
    const amt = Math.round(Number(tx.amount_minor || 0));
    if (tx.kind === 'transfer' && tx.account_id === tx.to_account_id) continue;
    if (deltas.has(tx.account_id) && afterCp(tx, latestCp.get(tx.account_id))) {
      deltas.set(tx.account_id, deltas.get(tx.account_id) + (tx.kind === 'income' ? amt : -amt));
    }
    if (tx.kind === 'transfer' && tx.to_account_id && deltas.has(tx.to_account_id) && afterCp(tx, latestCp.get(tx.to_account_id))) {
      const toAmt = tx.to_amount_minor != null ? Math.round(Number(tx.to_amount_minor)) : amt;
      deltas.set(tx.to_account_id, deltas.get(tx.to_account_id) + toAmt);
    }
  }

  const balances = [...fin.accounts]
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.name).localeCompare(String(b.name)))
    .map((a) => {
      const cp = latestCp.get(a.id);
      const balanceMinor = (cp ? cp.cp_amount_minor : 0) + (deltas.get(a.id) || 0);
      const scale = minorScaleFor(a.currency, fxScaleMap);
      const rate = fxRateMap.get(a.currency);
      const balanceSgdMinor = rate != null ? Math.round((balanceMinor / scale) * rate * 100) : null;
      return { ...a, balanceMinor, balanceSgdMinor, last_calibrated_date: cp ? cp.cp_date : '' };
    });

  const monthlyMap = new Map();
  for (const tx of fin.transactions) {
    if (!['income', 'expense'].includes(tx.kind)) continue;
    if (Number(tx.include_in_stats ?? 1) !== 1) continue;
    const ym = String(tx.tx_date || '').slice(0, 7);
    if (!ym) continue;
    const cur = monthlyMap.get(ym) || { year_month: ym, incomeMinor: 0, expenseMinor: 0, tx_count: 0 };
    const scale = minorScaleFor(tx.currency, fxScaleMap);
    const rate = tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : fxRateMap.get(tx.currency);
    if (rate != null) {
      const sgdMinor = Math.round((Number(tx.amount_minor || 0) / scale) * rate * 100);
      if (tx.kind === 'income') cur.incomeMinor += sgdMinor;
      else cur.expenseMinor += sgdMinor;
    }
    cur.tx_count += 1;
    monthlyMap.set(ym, cur);
  }
  const monthly = [...monthlyMap.values()]
    .map((m) => ({ ...m, netMinor: m.incomeMinor - m.expenseMinor }))
    .sort((a, b) => b.year_month.localeCompare(a.year_month));

  return { balances, monthly, catMap, accMap, fxRateMap, fxScaleMap };
}

function renderFinanceMarkdown(fin, contents, secNo) {
  const { balances, monthly, catMap, accMap, fxRateMap, fxScaleMap } = computeFinanceSummary(fin);
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.finance}`, ''];
  const activeBalances = balances.filter((b) => !b.archived);
  const netWorthMinor = activeBalances.reduce((s, b) => s + (b.balanceSgdMinor || 0), 0);
  lines.push(`- 活跃账户数：${activeBalances.length}（总账户 ${balances.length}），折合净资产：**${formatMinorMoney(netWorthMinor, 'SGD')}**`);
  lines.push(`- 分类数：${fin.categories.length}，流水记录数：${fin.transactions.length}`, '');

  lines.push('### 账户实时余额汇总', '');
  lines.push(balances.length ? makeTable(
    ['账户', '归属', '类型', '币种', '原币余额', '折合 SGD', '状态', '最近校准日'],
    balances.map((b) => [
      b.name,
      memberLabel(b.owner, contents),
      labelFor(ACCOUNT_TYPE_SHORT, b.account_type),
      b.currency,
      formatMinorMoney(b.balanceMinor, b.currency, { showSymbol: false, fxScaleMap }),
      b.balanceSgdMinor != null ? formatMinorMoney(b.balanceSgdMinor, 'SGD', { showSymbol: false }) : '—',
      b.archived ? '已归档' : '启用',
      b.last_calibrated_date || '—',
    ]),
  ) : '暂无账户记录。');

  lines.push('', '### 月度收支概览（SGD）', '');
  lines.push(monthly.length ? makeTable(
    ['月份', '收入（SGD）', '支出（SGD）', '净结余（SGD）', '笔数'],
    monthly.map((m) => [
      m.year_month,
      formatMinorMoney(m.incomeMinor, 'SGD', { showSymbol: false }),
      formatMinorMoney(m.expenseMinor, 'SGD', { showSymbol: false }),
      formatMinorMoney(m.netMinor, 'SGD', { showSymbol: false }),
      String(m.tx_count),
    ]),
  ) : '暂无月度收支统计。');

  lines.push('', '### 交易明细', '');
  const txs = [...fin.transactions].sort((a, b) =>
    `${b.tx_date || ''} ${b.tx_time || '00:00'} ${b.id}`.localeCompare(`${a.tx_date || ''} ${a.tx_time || '00:00'} ${a.id}`),
  );
  lines.push(txs.length ? makeTable(
    ['日期', '时间', '类型', '分类', '账户', '转入账户', '金额', '币种', '折合 SGD', '成员', '备注'],
    txs.map((tx) => {
      const cat = tx.category_id ? catMap.get(tx.category_id) : null;
      const acc = accMap.get(tx.account_id);
      const toAcc = tx.to_account_id ? accMap.get(tx.to_account_id) : null;
      const scale = minorScaleFor(tx.currency, fxScaleMap);
      const rate = tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : fxRateMap.get(tx.currency);
      const sgdMinor = rate != null ? Math.round((Number(tx.amount_minor || 0) / scale) * rate * 100) : null;
      return [
        tx.tx_date || '', tx.tx_time || '00:00',
        labelFor(TX_KIND_LABELS, tx.kind),
        cat ? `${cat.group_name}/${cat.name}` : '',
        acc ? acc.name : tx.account_id,
        toAcc ? toAcc.name : (tx.to_account_id || ''),
        formatMinorMoney(tx.amount_minor, tx.currency, { showSymbol: false, fxScaleMap }),
        tx.currency || '',
        sgdMinor != null ? formatMinorMoney(sgdMinor, 'SGD', { showSymbol: false }) : '—',
        memberLabel(tx.created_by || tx.updated_by, contents),
        tx.note || '',
      ];
    }),
  ) : '暂无交易流水。');
  return { section: lines.join('\n'), count: fin.transactions.length };
}

function renderStorageMarkdown(st, secNo) {
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.storage}`, ''];
  const lowItems = st.items.filter((it) => {
    const low = Number(it.low_threshold ?? 1);
    return Number.isFinite(low) && low > 0 && (Number(it.stock ?? 0) + Number(it.opened ?? 0)) <= low;
  });
  lines.push(`- 物品总数：${st.items.length}，分类数：${st.categories.length}，待补货：${lowItems.length}`, '');
  if (lowItems.length) {
    lines.push('### 待补货清单', '', makeTable(
      ['物品名称', '分类', '库存', '拆封', '单位', '低库存阈值', '备注'],
      lowItems.map((it) => [it.name, it.category || '', String(it.stock ?? 0), String(it.opened ?? 0), it.unit || '', String(it.low_threshold ?? 1), it.note || '']),
    ), '');
  }
  const byCat = new Map();
  for (const c of st.categories) byCat.set(c, []);
  for (const it of st.items) {
    const key = it.category || '未分类';
    if (!byCat.has(key)) byCat.set(key, []);
    byCat.get(key).push(it);
  }
  if (!st.items.length) lines.push('暂无库存物品。');
  else {
    for (const [cat, list] of byCat.entries()) {
      if (!list.length) continue;
      list.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'));
      lines.push(`### ${mdCell(cat)}（${list.length}）`, '', makeTable(
        ['物品名称', '库存', '库存补充', '拆封', '拆封补充', '单位', '阈值', '备注'],
        list.map((it) => [it.name || '', String(it.stock ?? 0), it.stock_note || '', String(it.opened ?? 0), it.opened_note || '', it.unit || '', String(it.low_threshold ?? 1), it.note || '']),
      ), '');
    }
  }
  return { section: lines.join('\n').trimEnd(), count: st.items.length };
}

function renderWeatherMarkdown(events, contents, secNo) {
  const rows = [...(replayEntityBuckets(events, new Set(['weather'])).weather?.values() || [])]
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.weather}`, ''];
  lines.push(rows.length ? makeTable(
    ['日期', '成员', '类型', '星星', '标题', '状态', '销案说明', '销案日期', '备注'],
    rows.map((r) => [
      r.record_date || '', memberLabel(r.member || 'J', contents), labelFor(WEATHER_KIND_LABELS, r.kind),
      r.kind === 'sunny' ? String(Number(r.points ?? 1)) : '—', r.title || '',
      r.kind === 'sunny' ? '已记录' : (r.resolved ? '已销案' : '待销案'),
      r.resolve_note || '', r.resolved_date || '', r.note || '',
    ]),
  ) : '暂无晴雨记录。');
  return { section: lines.join('\n'), count: rows.length };
}

function renderWishlistMarkdown(events, contents, secNo) {
  const rows = [...(replayEntityBuckets(events, new Set(['wish'])).wish?.values() || [])]
    .sort((a, b) => (a.status || 'open').localeCompare(b.status || 'open') || (b.updated_at || '').localeCompare(a.updated_at || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.wishlist}`, ''];
  lines.push(rows.length ? makeTable(
    ['状态', '分类', '提出人', '心愿内容', '完成日期', '地点/链接', '备注'],
    rows.map((r) => [
      labelFor(WISHLIST_STATUS_LABELS, r.status || 'open'),
      labelFor(WISHLIST_CATEGORY_LABELS, r.category),
      memberLabel(r.member || 'family', contents),
      r.title || '', r.completed_date || '', r.location_url || '', r.note || '',
    ]),
  ) : '暂无心愿记录。');
  return { section: lines.join('\n'), count: rows.length };
}

function renderTasksMarkdown(events, secNo) {
  const rows = [...(replayEntityBuckets(events, new Set(['task'])).task?.values() || [])]
    .sort((a, b) => (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0) || (a.target_date || '9999').localeCompare(b.target_date || '9999'));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.tasks}`, ''];
  lines.push(rows.length ? makeTable(
    ['状态', '标题', '分类', '目标日期', '完成日期', '备注'],
    rows.map((r) => [
      labelFor(TASK_STATUS_LABELS, r.status || 'todo'), r.title || '',
      labelFor(TASK_CATEGORY_LABELS, r.category), r.target_date || '', r.completed_date || '', r.note || '',
    ]),
  ) : '暂无任务记录。');
  return { section: lines.join('\n'), count: rows.length };
}

function renderJournalMarkdown(events, contents, secNo) {
  const rows = [...(replayEntityBuckets(events, new Set(['journal'])).journal?.values() || [])]
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.journal}`, ''];
  lines.push(rows.length ? makeTable(
    ['日期', '归属', '标题', '内容'],
    rows.map((r) => [r.record_date || '', memberLabel(r.member || 'family', contents), r.title || '', r.content || '']),
  ) : '暂无日志记录。');
  return { section: lines.join('\n'), count: rows.length };
}

function renderHealthMarkdown(events, contents, secNo) {
  const buckets = replayEntityBuckets(events, new Set(['health_profile', 'measurement', 'medical']));
  const profiles = [...(buckets.health_profile?.values() || [])];
  const measurements = [...(buckets.measurement?.values() || [])].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const medical = [...(buckets.medical?.values() || [])].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.health}`, ''];
  if (profiles.length) {
    lines.push('### 健康档案', '', makeTable(
      ['成员', '键', '值'],
      profiles.map((p) => [memberLabel(p.member || 'J', contents), p.key || String(p.id).split(':').pop(), String(p.value ?? '')]),
    ), '');
  }
  lines.push('### 身高体重记录', '', measurements.length ? makeTable(
    ['日期', '成员', '身高 (cm)', '体重 (kg)', '备注'],
    measurements.map((m) => [m.record_date || '', memberLabel(m.member || 'J', contents), m.height_cm ?? '', m.weight_kg ?? '', m.note || '']),
  ) : '暂无身高体重记录。', '');
  lines.push('### 就医与疫苗记录', '', medical.length ? makeTable(
    ['日期', '成员', '类型', '项目', '诊所/医院', '备注'],
    medical.map((m) => [m.record_date || '', memberLabel(m.member || 'J', contents), labelFor(HEALTH_RECORD_TYPE_LABELS, m.record_type), m.item || '', m.clinic || '', m.note || '']),
  ) : '暂无就医或疫苗记录。');
  return { section: lines.join('\n').trimEnd(), count: profiles.length + measurements.length + medical.length };
}

function renderVaultMarkdown(vaultRows, contents, secNo) {
  const rows = [...vaultRows]
    .sort((a, b) => (a.category || '').localeCompare(b.category || '') || (a.expiry_date || '9999').localeCompare(b.expiry_date || '9999'));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.vault}`, ''];
  lines.push(rows.length ? makeTable(
    ['分类', '成员', '名称', '号码', '到期日', '备注'],
    rows.map((r) => [labelFor(VAULT_CATEGORY_LABELS, r.category), memberLabel(r.member || 'family', contents), r.title || '', r.exportIdentifier, r.expiry_date || '', r.note || '']),
  ) : '暂无证件或银行卡记录。');
  return { section: lines.join('\n'), count: rows.length };
}

function renderOrbitMarkdown(events, secNo) {
  const buckets = replayEntityBuckets(events, new Set(['education_meta', 'school']));
  const eduEntries = [...(buckets.education_meta?.entries() || [])];
  const schools = [...(buckets.school?.values() || [])];
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.orbit}`, ''];
  if (eduEntries.length) {
    lines.push('### 核心现状与底牌', '', makeTable(['项目', '说明'], eduEntries.map(([k, r]) => [k, String(r.value ?? '')])), '');
  }
  lines.push('### 双城备选与保底学校', '', schools.length ? makeTable(
    ['城市', '学校名称', '类型', '阶段', '区域', '状态', '备注'],
    schools.map((s) => [labelFor(ORBIT_CITY_LABELS, s.city), s.name || '', labelFor(ORBIT_SCHOOL_TYPE_LABELS, s.school_type), s.stage || '', s.area || '', labelFor(ORBIT_SCHOOL_STATUS_LABELS, s.status), s.note || '']),
  ) : '暂无学校调研记录。');
  return { section: lines.join('\n').trimEnd(), count: eduEntries.length + schools.length };
}

export async function exportFamilyMarkdown(store, scope = 'all', {
  contents = null,
  onProgress,
  includeRawVaultIds = false,
  vaultFieldKey = null,
} = {}) {
  const domains = resolveDomains(scope);
  const bundle = await fetchDomainBundle(store, domains, onProgress);

  let vaultRows = [];
  if (domains.includes('vault')) {
    const rawVault = [...(replayEntityBuckets(bundle.data.vault.events, new Set(['vault_item'])).vault_item?.values() || [])];
    vaultRows = await Promise.all(rawVault.map(async (r) => ({
      ...r,
      exportIdentifier: await formatVaultIdentifierForExport(r.identifier, { includeRawVaultIds, vaultFieldKey }),
    })));
  }

  onProgress?.('正在生成 Markdown 备份文档…');
  const exportedAt = new Date().toISOString();
  const title = scope === 'all' ? 'Family Suite 全量数据备份' : `${EXPORT_DOMAIN_LABELS[scope] || scope} 数据备份`;
  const srcText = bundle.source === 'remote' ? '云端最新数据' : (bundle.source === 'cache' ? '本机离线缓存' : '云端与本机缓存混合');
  const vaultNote = domains.includes('vault') ? (includeRawVaultIds ? ' · 证照号码：明文' : ' · 证照号码：已脱敏') : '';
  const frontmatter = [
    '---',
    `title: ${title}`,
    `scope: ${scope}`,
    `exported_at: ${exportedAt}`,
    `source: ${bundle.source}`,
    '---',
    '',
    `# ${title}`,
    '',
    `> 导出时间：${exportedAt} · 数据来源：${srcText}${vaultNote}`,
    '',
  ];

  const sections = [];
  const counts = {};
  domains.forEach((domain, idx) => {
    const secNo = idx + 1;
    let res;
    if (domain === 'finance') res = renderFinanceMarkdown(replayFinance(bundle.data.finance.config, bundle.data.finance.events), contents, secNo);
    else if (domain === 'storage') res = renderStorageMarkdown(replayStorage(bundle.data.storage.config, bundle.data.storage.events), secNo);
    else if (domain === 'weather') res = renderWeatherMarkdown(bundle.data.weather.events, contents, secNo);
    else if (domain === 'wishlist') res = renderWishlistMarkdown(bundle.data.wishlist.events, contents, secNo);
    else if (domain === 'tasks') res = renderTasksMarkdown(bundle.data.tasks.events, secNo);
    else if (domain === 'journal') res = renderJournalMarkdown(bundle.data.journal.events, contents, secNo);
    else if (domain === 'health') res = renderHealthMarkdown(bundle.data.health.events, contents, secNo);
    else if (domain === 'vault') res = renderVaultMarkdown(vaultRows, contents, secNo);
    else if (domain === 'orbit') res = renderOrbitMarkdown(bundle.data.orbit.events, secNo);
    if (res) { sections.push(res.section); counts[domain] = res.count; }
  });

  const markdown = [...frontmatter, sections.join('\n\n'), ''].join('\n');
  return {
    filename: buildFilename(scope, 'md'),
    blob: new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
    summary: { scope, domains, source: bundle.source, fallbackDomains: bundle.fallbackDomains, counts },
  };
}
