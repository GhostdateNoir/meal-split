(() => {
  'use strict';

  const STORAGE_KEY = 'dinner_split_state_v2';

  const CURRENCIES = {
    USD: { symbol: '$', decimals: 2, unit: 100, step: 0.5 },
    KHR: { symbol: '៛', decimals: 0, unit: 1, step: 500 },
    THB: { symbol: '฿', decimals: 2, unit: 100, step: 5 },
    EUR: { symbol: '€', decimals: 2, unit: 100, step: 0.5 },
    GBP: { symbol: '£', decimals: 2, unit: 100, step: 0.5 }
  };

  const AVATAR_COLORS = [
    '#0f766e',
    '#2563eb',
    '#d97706',
    '#e11d48',
    '#059669',
    '#c2410c',
    '#4338ca',
    '#0284c7',
    '#b45309',
    '#475569'
  ];

  const uid = () => 'p_' + Math.random().toString(36).slice(2, 9);

  function cInfo(code = state.currency) {
    return CURRENCIES[code] || CURRENCIES.USD;
  }

  function toUnits(amount, code = state.currency) {
    return Math.round((Number(amount) || 0) * cInfo(code).unit);
  }

  function fromUnits(units, code = state.currency) {
    return units / cInfo(code).unit;
  }

  // Exact integer distribution so sum ALWAYS equals exact totalUnits (never off by 0.01)
  function distributeExact(totalUnits, weights) {
    const n = weights.length;
    if (n === 0) return [];
    const safeTotal = Math.max(0, Math.round(totalUnits));
    const sumW = weights.reduce((s, w) => s + Math.max(0, w), 0);

    if (sumW <= 0) {
      const base = Math.floor(safeTotal / n);
      const rem = safeTotal - base * n;
      return weights.map((_, i) => base + (i < rem ? 1 : 0));
    }

    const raw = weights.map((w) => (Math.max(0, w) / sumW) * safeTotal);
    const floors = raw.map((v) => Math.floor(v));
    let rem = safeTotal - floors.reduce((s, v) => s + v, 0);

    const order = raw
      .map((v, i) => ({ i, frac: v - floors[i] }))
      .sort((a, b) => b.frac - a.frac);

    for (let k = 0; k < rem; k++) {
      floors[order[k % n].i] += 1;
    }
    return floors;
  }

  function defaultState() {
    return {
      title: 'Meal with Friends',
      location: '',
      total: 80,
      currency: 'USD',
      theme: 'auto',
      receiverName: 'TOKLA CHHUON',
      thankYouNote: 'Thank You for Dining Together! See You Next Time',
      includeQr: true,
      showPaidOnImage: true,
      paidDefaultMigrated: true,
      cardStyle: 'light',
      customQrDataUrl: null,
      participants: [
        { id: uid(), name: 'Tokla', amount: 20, pinned: false, paid: true, color: AVATAR_COLORS[0] },
        { id: uid(), name: 'Friend 2', amount: 20, pinned: false, paid: false, color: AVATAR_COLORS[1] },
        { id: uid(), name: 'Friend 3', amount: 20, pinned: false, paid: false, color: AVATAR_COLORS[2] },
        { id: uid(), name: 'Friend 4', amount: 20, pinned: false, paid: false, color: AVATAR_COLORS[3] }
      ],
      history: []
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const merged = Object.assign(defaultState(), parsed);
      if (!parsed.paidDefaultMigrated) {
        merged.showPaidOnImage = true;
        merged.paidDefaultMigrated = true;
      }
      return merged;
    } catch {
      return defaultState();
    }
  }

  let state = loadState();
  let deferredInstallPrompt = null;
  let toastTimer = null;
  let qrImageObj = null;
  let appIconImg = null;

  (function loadAppIcon() {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      appIconImg = img;
      if (typeof renderShareCanvas === 'function') renderShareCanvas();
    };
    img.src = './icon-192.png';
  })();

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore quota errors
    }
  }

  function formatMoney(amount, code = state.currency) {
    const info = cInfo(code);
    const num = Number.isFinite(amount) ? amount : 0;
    const formatted = num.toLocaleString('en-US', {
      minimumFractionDigits: info.decimals,
      maximumFractionDigits: info.decimals
    });
    return code === 'KHR' ? `${formatted} ${info.symbol}` : `${info.symbol}${formatted}`;
  }

  function plainNumber(amount, code = state.currency) {
    const info = cInfo(code);
    const num = Number.isFinite(amount) ? amount : 0;
    return num.toLocaleString('en-US', {
      minimumFractionDigits: info.decimals,
      maximumFractionDigits: info.decimals
    });
  }

  function editableNumber(amount, code = state.currency) {
    const info = cInfo(code);
    const num = Number.isFinite(amount) ? amount : 0;
    if (num === 0) return '';
    return info.decimals === 0 ? String(Math.round(num)) : String(Math.round(num * 100) / 100);
  }

  function parseNumeric(str) {
    const cleaned = String(str || '').replace(/[^0-9.]/g, '');
    const parts = cleaned.split('.');
    const norm = parts.length > 2 ? parts[0] + '.' + parts.slice(1).join('') : cleaned;
    const v = parseFloat(norm);
    return Number.isFinite(v) ? v : 0;
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let openDiscountId = null;
  let openHelpId = null;
  let openExtraId = null;

  function discountLabel(p) {
    if (!p || !p.discountType || !p.discountValue || p.discountValue <= 0) return '';
    if (p.discountType === 'pct') {
      return p.discountValue >= 100 ? 'Free' : `${p.discountValue}% Off`;
    }
    return `-${formatMoney(p.discountValue)}`;
  }

  function getHelps(p) {
    if (!p) return [];
    if (!Array.isArray(p.helps)) {
      p.helps = p.helpedBy && p.helpedAmount > 0 ? [{ by: p.helpedBy, amount: p.helpedAmount }] : [];
      delete p.helpedBy;
      delete p.helpedAmount;
    }
    return p.helps.filter((h) => h && h.by && h.amount > 0 && state.participants.some((x) => x.id === h.by));
  }

  function helpLabel(p) {
    const helps = getHelps(p);
    if (!helps.length) return '';
    const totalHelped = helps.reduce((s, h) => s + (Number(h.amount) || 0), 0);
    const names = helps.map((h) => {
      const helper = state.participants.find((x) => x.id === h.by);
      return (helper?.name?.trim() || 'Friend').slice(0, 12);
    });
    const who = names.length === 1
      ? names[0]
      : (names.length === 2 ? `${names[0]} & ${names[1]}` : `${names.length} Friends`);
    if (toUnits(p.amount) <= 0) return `Covered by ${who}`;
    return `${who} Shared -${formatMoney(totalHelped)}`;
  }

  function undoHelpPay(p, onlyHelperId = null) {
    const list = getHelps(p);
    if (!list.length) {
      p.helps = [];
      return;
    }
    const kept = [];
    for (const h of list) {
      if (onlyHelperId && h.by !== onlyHelperId) {
        kept.push(h);
        continue;
      }
      const prevHelper = state.participants.find((x) => x.id === h.by);
      if (prevHelper) {
        const restoreU = Math.min(toUnits(h.amount), toUnits(prevHelper.amount));
        if (restoreU > 0) {
          prevHelper.amount = fromUnits(toUnits(prevHelper.amount) - restoreU);
          p.amount = fromUnits(toUnits(p.amount) + restoreU);
        }
      }
    }
    p.helps = kept;
  }

  // Transfer part/all of personId's share directly to 1 or more selected helpers WITHOUT affecting anyone else!
  function applyHelpPay(personId, helperIdsInput, mode, rawValue) {
    const p = state.participants.find((x) => x.id === personId);
    if (!p) return;

    const rawIds = Array.isArray(helperIdsInput) ? helperIdsInput : (helperIdsInput ? [helperIdsInput] : []);
    const val = parseFloat(rawValue) || 0;
    if (!mode || val <= 0) {
      if (rawIds.length === 1) {
        undoHelpPay(p, rawIds[0]);
      } else {
        undoHelpPay(p, null);
      }
      saveState();
      return { cleared: true };
    }

    const helpers = rawIds
      .map((id) => state.participants.find((x) => x.id === id && x.id !== personId))
      .filter((h, idx, arr) => h && arr.findIndex((x) => x.id === h.id) === idx);

    if (!helpers.length) {
      showToast('Select at least one friend to share the bill');
      return { noop: true };
    }

    // Reverse any existing entries from these same helper(s) first; other helpers stay stacked cleanly!
    helpers.forEach((h) => undoHelpPay(p, h.id));

    const targetU = toUnits(p.amount);
    if (targetU <= 0) {
      showToast(`${p.name} already owes ${formatMoney(0)}`);
      saveState();
      return { noop: true };
    }

    let deltaU = 0;
    if (mode === 'pct') {
      const pct = Math.max(0, Math.min(100, val));
      deltaU = Math.round((targetU * pct) / 100);
    } else {
      deltaU = Math.min(targetU, Math.max(0, toUnits(val)));
    }

    if (deltaU <= 0) {
      saveState();
      return { noop: true };
    }

    const perHelperU = distributeExact(deltaU, helpers.map(() => 1));
    p.amount = fromUnits(targetU - deltaU);
    p.pinned = true;

    const existing = getHelps(p);
    helpers.forEach((h, i) => {
      if (perHelperU[i] <= 0) return;
      h.amount = fromUnits(toUnits(h.amount) + perHelperU[i]);
      h.pinned = true;
      existing.push({ by: h.id, amount: fromUnits(perHelperU[i]) });
    });
    p.helps = existing;
    saveState();

    const who = helpers.length === 1
      ? helpers[0].name
      : (helpers.length === 2 ? `${helpers[0].name} & ${helpers[1].name}` : `${helpers.length} Friends`);
    return { applied: true, helperName: who, amount: fromUnits(deltaU) };
  }

  function getExtras(p) {
    if (!p || !Array.isArray(p.extras)) return [];
    return p.extras.filter((e) => e && Number(e.amount) > 0);
  }

  function extraUnits(p) {
    return getExtras(p).reduce((s, e) => s + toUnits(e.amount), 0);
  }

  function extraLabel(p) {
    const list = getExtras(p);
    if (!list.length) return '';
    const totalEx = list.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    if (list.length === 1) {
      const note = (list[0].note || '').trim().slice(0, 14);
      return note ? `+${formatMoney(totalEx)} · ${note}` : `+${formatMoney(totalEx)} Extra`;
    }
    return `+${formatMoney(totalEx)} (${list.length} Extras)`;
  }

  function addExtraItem(personId, rawAmount, rawNote, mode = 'in') {
    const p = state.participants.find((x) => x.id === personId);
    if (!p) return null;
    const val = parseFloat(rawAmount) || 0;
    const extraU = toUnits(val);
    if (extraU <= 0) {
      showToast('Enter an extra amount');
      return null;
    }
    const cleanNote = String(rawNote || '').trim().slice(0, 24);
    const cleanMode = mode === 'add' ? 'add' : 'in';

    if (!Array.isArray(p.extras)) p.extras = [];

    if (cleanMode === 'add') {
      state.total = fromUnits(toUnits(state.total) + extraU);
      p.amount = fromUnits(toUnits(p.amount) + extraU);
      p.extras.push({ id: uid(), amount: fromUnits(extraU), note: cleanNote, mode: 'add' });
      saveState();
      return { amount: fromUnits(extraU), note: cleanNote, mode: 'add' };
    }

    // Mode 'in': extra is inside the fixed Total Bill
    const totalU = toUnits(state.total);
    const manualPinnedOthersU = state.participants
      .filter((x) => x.id !== personId && x.pinned && !(x.discountType && x.discountValue > 0))
      .reduce((s, x) => s + toUnits(x.amount), 0);
    const existingPoolExtrasU = state.participants
      .filter((x) => !(x.pinned && !(x.discountType && x.discountValue > 0)))
      .reduce((s, x) => s + extraUnits(x), 0);
    const maxAvailU = Math.max(0, totalU - manualPinnedOthersU - existingPoolExtrasU);
    if (maxAvailU <= 0) {
      showToast('No remaining bill amount — use "+ Add on Top of Total" instead');
      return null;
    }
    const appliedU = Math.min(extraU, maxAvailU);
    p.extras.push({ id: uid(), amount: fromUnits(appliedU), note: cleanNote, mode: 'in' });
    if (p.pinned && !(p.discountType && p.discountValue > 0)) {
      p.pinned = false;
    }
    rebalanceToTotal(true);
    saveState();
    return { amount: fromUnits(appliedU), note: cleanNote, mode: 'in' };
  }

  function removeExtraItem(personId, extraId = null) {
    const p = state.participants.find((x) => x.id === personId);
    if (!p) return;
    const list = getExtras(p);
    if (!list.length) {
      p.extras = [];
      return;
    }
    const kept = [];
    let removedAddU = 0;
    let removedInU = 0;
    for (const item of list) {
      if (extraId && item.id !== extraId) {
        kept.push(item);
        continue;
      }
      if (item.mode === 'add') {
        removedAddU += toUnits(item.amount);
      } else {
        removedInU += toUnits(item.amount);
      }
    }
    p.extras = kept;
    if (removedAddU > 0) {
      state.total = fromUnits(Math.max(0, toUnits(state.total) - removedAddU));
      p.amount = fromUnits(Math.max(0, toUnits(p.amount) - removedAddU));
    }
    if (removedInU > 0) {
      rebalanceToTotal(true);
    }
    saveState();
  }

  function clearAllBill() {
    state.total = 0;
    state.title = 'Meal with Friends';
    state.location = '';
    state.participants.forEach((p) => {
      p.amount = 0;
      p.pinned = false;
      p.paid = false;
      p.discountType = null;
      p.discountValue = 0;
      p.discountBase = null;
      p.helps = [];
      p.extras = [];
    });
    openDiscountId = null;
    openHelpId = null;
    openExtraId = null;
    saveState();
  }

  function getDiscountPoolBase() {
    const manualPinned = state.participants.filter(
      (x) => x.pinned && !(x.discountType && x.discountValue > 0)
    );
    const manualPinnedU = manualPinned.reduce((s, x) => s + toUnits(x.amount), 0);
    const poolMembers = state.participants.filter(
      (x) => !(x.pinned && !(x.discountType && x.discountValue > 0))
    );
    if (!poolMembers.length) return 0;
    const poolExtrasU = poolMembers.reduce((s, x) => s + extraUnits(x), 0);
    const sharedU = Math.max(0, toUnits(state.total) - manualPinnedU - poolExtrasU);
    return fromUnits(sharedU) / poolMembers.length;
  }

  // Core Fixed-Total Split Logic
  function resetEqualSplit() {
    const n = state.participants.length;
    if (!n) return;
    const totalU = toUnits(state.total);
    const shares = distributeExact(totalU, state.participants.map(() => 1));
    state.participants.forEach((p, idx) => {
      p.pinned = false;
      p.discountType = null;
      p.discountValue = 0;
      p.discountBase = null;
      p.helps = [];
      p.extras = [];
      p.amount = fromUnits(shares[idx]);
    });
    openDiscountId = null;
    openHelpId = null;
    openExtraId = null;
    saveState();
  }

  function rebalanceToTotal(equalizeUnlocked = false) {
    const n = state.participants.length;
    if (!n) return;
    const totalU = toUnits(state.total);
    const poolBase = getDiscountPoolBase();

    // Keep discounted participants synced to their pre-discount pool share (respecting manually pinned amounts & extras)
    state.participants.forEach((p) => {
      if (p.discountType === 'pct' && p.discountValue > 0) {
        const base = Number.isFinite(p.discountBase) ? p.discountBase : poolBase;
        p.pinned = true;
        p.amount = fromUnits(toUnits(base * (1 - Math.min(100, p.discountValue) / 100)) + extraUnits(p));
      } else if (p.discountType === 'amt' && p.discountValue > 0) {
        const base = Number.isFinite(p.discountBase) ? p.discountBase : poolBase;
        p.pinned = true;
        p.amount = fromUnits(toUnits(Math.max(0, base - p.discountValue)) + extraUnits(p));
      }
    });

    const pinned = state.participants.filter((p) => p.pinned);
    const unlocked = state.participants.filter((p) => !p.pinned);

    if (unlocked.length === 0) {
      const weights = state.participants.map((p) => toUnits(p.amount));
      const shares = distributeExact(totalU, weights);
      state.participants.forEach((p, i) => (p.amount = fromUnits(shares[i])));
      return;
    }

    let pinnedU = pinned.reduce((s, p) => s + toUnits(p.amount), 0);
    if (pinnedU > totalU) {
      const scaled = distributeExact(totalU, pinned.map((p) => toUnits(p.amount)));
      pinned.forEach((p, i) => (p.amount = fromUnits(scaled[i])));
      unlocked.forEach((p) => (p.amount = 0));
      return;
    }

    const remU = totalU - pinnedU;
    const unlockedExtrasU = unlocked.reduce((s, p) => s + extraUnits(p), 0);
    if (unlockedExtrasU > 0 && remU <= unlockedExtrasU) {
      const scaledEx = distributeExact(remU, unlocked.map((p) => extraUnits(p)));
      unlocked.forEach((p, i) => (p.amount = fromUnits(scaledEx[i])));
      return;
    }

    const sharedRemU = remU - unlockedExtrasU;
    const weights = equalizeUnlocked
      ? unlocked.map(() => 1)
      : unlocked.map((p) => Math.max(0, toUnits(p.amount) - extraUnits(p)));
    const shares = distributeExact(sharedRemU, weights);
    unlocked.forEach((p, i) => (p.amount = fromUnits(shares[i] + extraUnits(p))));
  }

  function applyDiscount(personId, type, rawValue) {
    const p = state.participants.find((x) => x.id === personId);
    if (!p) return false;
    const n = state.participants.length;
    if (n <= 1) {
      showToast('Add another participant to discount someone');
      return false;
    }

    const val = parseFloat(rawValue) || 0;
    if (!type || val <= 0) {
      p.discountType = null;
      p.discountValue = 0;
      p.discountBase = null;
      p.pinned = false;
      rebalanceToTotal(true);
      saveState();
      return true;
    }

    const otherUnlocked = state.participants.filter((x) => x.id !== personId && !x.pinned);
    if (otherUnlocked.length === 0) {
      showToast('Unlock at least one other friend to absorb the discount');
      return false;
    }

    const wasManuallyPinned = p.pinned && !(p.discountType && p.discountValue > 0);
    if (wasManuallyPinned) {
      p.discountBase = Math.max(0, fromUnits(toUnits(p.amount) - extraUnits(p)));
    }
    const baseShare = Number.isFinite(p.discountBase) ? p.discountBase : getDiscountPoolBase();

    if (type === 'pct') {
      const clamped = Math.max(0, Math.min(100, Math.round(val * 10) / 10));
      p.discountType = 'pct';
      p.discountValue = clamped;
      const discountedAmt = baseShare * (1 - clamped / 100) + fromUnits(extraUnits(p));
      adjustParticipantAmount(personId, discountedAmt, true);
      return true;
    } else if (type === 'amt') {
      const clamped = Math.max(0, val);
      p.discountType = 'amt';
      p.discountValue = clamped;
      const discountedAmt = Math.max(0, baseShare - clamped) + fromUnits(extraUnits(p));
      adjustParticipantAmount(personId, discountedAmt, true);
      return true;
    }
    return false;
  }

  // Adjust one participant's amount while strictly keeping total constant!
  function adjustParticipantAmount(personId, newRawAmount, autoPin = false) {
    const idx = state.participants.findIndex((p) => p.id === personId);
    if (idx === -1) return;
    const target = state.participants[idx];
    const totalU = toUnits(state.total);

    if (state.participants.length === 1) {
      target.amount = fromUnits(totalU);
      saveState();
      return;
    }

    if (autoPin) target.pinned = true;

    // Others that can absorb the difference: prefer other unlocked people; if none, use all other people
    let others = state.participants.filter((p) => p.id !== personId && !p.pinned);
    let lockedOthersSumU = state.participants
      .filter((p) => p.id !== personId && p.pinned)
      .reduce((s, p) => s + toUnits(p.amount), 0);

    if (others.length === 0) {
      // Every other person is pinned -> cap at available remaining so pinned amounts stay respected
      const maxU = Math.max(0, totalU - lockedOthersSumU);
      if (toUnits(newRawAmount) !== maxU) {
        showToast('All Others Are Pinned — Tap "Unlock All" to Adjust');
      }
      target.amount = fromUnits(maxU);
      saveState();
      return;
    }

    const maxAllowedU = Math.max(0, totalU - lockedOthersSumU);
    const clampedU = Math.max(0, Math.min(maxAllowedU, toUnits(newRawAmount)));
    target.amount = fromUnits(clampedU);

    const remainingU = totalU - lockedOthersSumU - clampedU;
    const otherExtrasU = others.reduce((s, p) => s + extraUnits(p), 0);
    if (otherExtrasU > 0 && remainingU <= otherExtrasU) {
      const scaledEx = distributeExact(remainingU, others.map((p) => extraUnits(p)));
      others.forEach((p, i) => {
        p.amount = fromUnits(scaledEx[i]);
      });
    } else {
      const sharedRemU = remainingU - otherExtrasU;
      const otherWeights = others.map((p) => Math.max(0, toUnits(p.amount) - extraUnits(p)));
      const newOtherShares = distributeExact(sharedRemU, otherWeights);
      others.forEach((p, i) => {
        p.amount = fromUnits(newOtherShares[i] + extraUnits(p));
      });
    }

    saveState();
  }

  function removeParticipant(personId) {
    if (state.participants.length <= 1) return null;
    const target = state.participants.find((p) => p.id === personId);
    if (!target) return null;

    // Clean any help-pay entries referencing the removed person
    state.participants.forEach((p) => {
      p.helps = getHelps(p).filter((h) => h.by !== personId);
    });

    state.participants = state.participants.filter((p) => p.id !== personId);
    if (openDiscountId === personId) openDiscountId = null;
    if (openHelpId === personId) openHelpId = null;

    rebalanceToTotal();
    saveState();
    return target.name;
  }

  function setParticipantCount(newCount) {
    const count = Math.max(1, Math.min(20, Math.round(newCount) || 1));
    const current = state.participants.length;
    if (count > current) {
      for (let i = current; i < count; i++) {
        const newId = uid();
        animateEnterIds.add(newId);
        state.participants.push({
          id: newId,
          name: `Friend ${i + 1}`,
          amount: 0,
          pinned: false,
          paid: false,
          helps: [],
          color: AVATAR_COLORS[i % AVATAR_COLORS.length]
        });
      }
      resetEqualSplit();
    } else if (count < current) {
      const removedIds = new Set(state.participants.slice(count).map((p) => p.id));
      state.participants = state.participants.slice(0, count);
      state.participants.forEach((p) => {
        p.helps = getHelps(p).filter((h) => !removedIds.has(h.by));
      });
      rebalanceToTotal();
      saveState();
    }
  }

  // DOM References
  const el = {
    currencySelect: document.getElementById('currency-select'),
    currencyPrefix: document.getElementById('currency-prefix'),
    eventTitleInput: document.getElementById('event-title-input'),
    eventLocationInput: document.getElementById('event-location-input'),
    todayBadge: document.getElementById('today-badge'),
    totalInput: document.getElementById('total-budget-input'),
    countInput: document.getElementById('participant-count-input'),
    btnCountMinus: document.getElementById('btn-count-minus'),
    btnCountPlus: document.getElementById('btn-count-plus'),
    btnResetEqual: document.getElementById('btn-reset-equal'),
    btnUnlockAll: document.getElementById('btn-unlock-all'),
    segmentedBar: document.getElementById('segmented-bar'),
    allocationText: document.getElementById('allocation-text'),
    paidSummary: document.getElementById('paid-summary'),
    participantsList: document.getElementById('participants-list'),
    shareCanvas: document.getElementById('share-canvas'),
    receiverNameInput: document.getElementById('receiver-name-input'),
    thankYouInput: document.getElementById('thank-you-input'),
    optIncludeQr: document.getElementById('opt-include-qr'),
    optRowReceiver: document.getElementById('opt-row-receiver'),
    optRowAutocrop: document.getElementById('opt-row-autocrop'),
    optAutoCrop: document.getElementById('opt-auto-crop'),
    optShowPaid: document.getElementById('opt-show-paid'),
    btnUploadQr: document.getElementById('btn-upload-qr'),
    btnResetQr: document.getElementById('btn-reset-qr'),
    qrFileInput: document.getElementById('qr-file-input'),
    historyList: document.getElementById('history-list'),
    themeToggle: document.getElementById('theme-toggle'),
    iconMoon: document.getElementById('icon-moon'),
    iconSun: document.getElementById('icon-sun'),
    themeColorMeta: document.getElementById('theme-color-meta'),
    installBanner: document.getElementById('install-banner'),
    btnInstallNow: document.getElementById('btn-install-now'),
    btnInstallDismiss: document.getElementById('btn-install-dismiss'),
    toast: document.getElementById('toast')
  };

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2300);
  }

  // Theme
  function resolveTheme() {
    if (state.theme === 'dark' || state.theme === 'light') return state.theme;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme() {
    const active = resolveTheme();
    document.documentElement.setAttribute('data-theme', active);
    el.iconMoon.classList.toggle('hidden', active === 'dark');
    el.iconSun.classList.toggle('hidden', active !== 'dark');
    el.themeColorMeta.setAttribute('content', active === 'dark' ? '#050c17' : '#0f3366');
  }

  function syncQrOptionUi() {
    const on = state.includeQr !== false;
    if (el.optIncludeQr) el.optIncludeQr.checked = on;
    if (el.optRowReceiver) el.optRowReceiver.classList.toggle('is-disabled', !on);
    if (el.optRowAutocrop) el.optRowAutocrop.classList.toggle('is-disabled', !on);
    if (el.btnUploadQr) el.btnUploadQr.classList.toggle('hidden', !on);
    if (el.btnResetQr) {
      el.btnResetQr.classList.toggle('hidden', !on || !state.customQrDataUrl);
    }
  }

  function syncQrResetButton() {
    syncQrOptionUi();
  }

  // Load QR Image (default cropped ABA KHQR or user uploaded QR)
  function loadQrImage(callback) {
    syncQrResetButton();
    const src = state.customQrDataUrl || window.DEFAULT_QR_DATA_URL || './qr-code.png';
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      qrImageObj = img;
      if (callback) callback();
    };
    img.onerror = () => {
      if (src !== './qr-code.png') {
        img.src = './qr-code.png';
      }
    };
    img.src = src;
  }

  // Detect exact QR square via 1:1:3:1:1 finder patterns (works on any bank/KHQR card, screenshot, or cropped QR)
  function detectQrSquare(img) {
    const maxDim = 600;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const sw = Math.max(1, Math.round(img.width * scale));
    const sh = Math.max(1, Math.round(img.height * scale));

    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(img, 0, 0, sw, sh);
    const data = tctx.getImageData(0, 0, sw, sh).data;

    function checkFinderRatio(r0, r1, r2, r3, r4) {
      const total = r0 + r1 + r2 + r3 + r4;
      if (total < 14) return false;
      const u = total / 7;
      const tol = u * 0.55;
      return (
        Math.abs(r0 - u) <= tol &&
        Math.abs(r1 - u) <= tol &&
        Math.abs(r2 - 3 * u) <= tol * 2.2 &&
        Math.abs(r3 - u) <= tol &&
        Math.abs(r4 - u) <= tol
      );
    }

    function buildDarkMask(mode) {
      const mask = new Uint8Array(sw * sh);
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3];
        if (a < 128) continue;
        if (mode === 'neutral') {
          if (r < 110 && g < 110 && b < 110) mask[p] = 1;
        } else {
          if (0.299 * r + 0.587 * g + 0.114 * b < 125) mask[p] = 1;
        }
      }
      return mask;
    }

    function findWithMask(mask) {
      function verifyVertical(cx, cy, uEst) {
        if (cx < 0 || cx >= sw || !mask[cy * sw + cx]) return null;
        let y0 = cy;
        while (y0 > 0 && mask[(y0 - 1) * sw + cx]) y0--;
        let y1 = cy;
        while (y1 < sh - 1 && mask[(y1 + 1) * sw + cx]) y1++;
        const cBlack = y1 - y0 + 1;

        let uw0 = y0 - 1;
        while (uw0 >= 0 && !mask[uw0 * sw + cx]) uw0--;
        const uWhite = y0 - 1 - uw0;
        if (uWhite <= 0 || uw0 < 0) return null;

        let ub0 = uw0;
        while (ub0 >= 0 && mask[ub0 * sw + cx]) ub0--;
        const uBlack = uw0 - ub0;

        let dw1 = y1 + 1;
        while (dw1 < sh && !mask[dw1 * sw + cx]) dw1++;
        const dWhite = dw1 - (y1 + 1);
        if (dWhite <= 0 || dw1 >= sh) return null;

        let db1 = dw1;
        while (db1 < sh && mask[db1 * sw + cx]) db1++;
        const dBlack = db1 - dw1;

        if (!checkFinderRatio(uBlack, uWhite, cBlack, dWhite, dBlack)) return null;
        const vTotal = uBlack + uWhite + cBlack + dWhite + dBlack;
        const vU = vTotal / 7;
        if (Math.abs(vU - uEst) > Math.max(uEst, vU) * 0.45) return null;
        return { cy: (ub0 + 1 + db1 - 1) / 2, u: vU };
      }

      const candidates = [];
      for (let y = 0; y < sh; y += 2) {
        const rowOff = y * sw;
        const runs = [];
        let cur = mask[rowOff];
        let st = 0;
        let cnt = 1;
        for (let x = 1; x < sw; x++) {
          const v = mask[rowOff + x];
          if (v === cur) {
            cnt++;
          } else {
            runs.push([cur, st, cnt]);
            cur = v;
            st = x;
            cnt = 1;
          }
        }
        runs.push([cur, st, cnt]);

        for (let i = 0; i <= runs.length - 5; i++) {
          if (!runs[i][0]) continue;
          const r0 = runs[i][2];
          const r1 = runs[i + 1][2];
          const r2 = runs[i + 2][2];
          const r3 = runs[i + 3][2];
          const r4 = runs[i + 4][2];
          if (!checkFinderRatio(r0, r1, r2, r3, r4)) continue;
          const total = r0 + r1 + r2 + r3 + r4;
          const u = total / 7;
          const cx = runs[i][1] + total / 2;
          const vRes = verifyVertical(Math.round(cx), y, u);
          if (vRes) {
            candidates.push({ x: cx, y: vRes.cy, u: (u + vRes.u) / 2 });
          }
        }
      }

      const clusters = [];
      for (const c of candidates) {
        let merged = false;
        for (const cl of clusters) {
          const dist = Math.hypot(c.x - cl.x, c.y - cl.y);
          if (dist < Math.max(cl.u, c.u) * 3.0) {
            const n = cl.n;
            cl.x = (cl.x * n + c.x) / (n + 1);
            cl.y = (cl.y * n + c.y) / (n + 1);
            cl.u = (cl.u * n + c.u) / (n + 1);
            cl.n = n + 1;
            merged = true;
            break;
          }
        }
        if (!merged) clusters.push({ x: c.x, y: c.y, u: c.u, n: 1 });
      }

      clusters.sort((a, b) => b.n - a.n);
      const top = clusters.slice(0, 14);
      let bestTri = null;
      let bestScore = -1;

      for (let i = 0; i < top.length; i++) {
        for (let j = i + 1; j < top.length; j++) {
          for (let k = j + 1; k < top.length; k++) {
            const a = top[i];
            const b = top[j];
            const c = top[k];
            const minU = Math.min(a.u, b.u, c.u);
            const maxU = Math.max(a.u, b.u, c.u);
            if (maxU / minU > 1.55) continue;

            const ds = [
              Math.hypot(a.x - b.x, a.y - b.y),
              Math.hypot(b.x - c.x, b.y - c.y),
              Math.hypot(c.x - a.x, c.y - a.y)
            ].sort((p, q) => p - q);

            if (ds[0] < 10 * minU) continue;
            if (Math.abs(ds[0] - ds[1]) / ds[1] > 0.16) continue;
            const leg = (ds[0] + ds[1]) / 2;
            if (Math.abs(ds[2] / leg - Math.SQRT2) > 0.18) continue;

            const score = a.n + b.n + c.n + ds[0] * 0.1;
            if (score > bestScore) {
              bestScore = score;
              bestTri = [a, b, c];
            }
          }
        }
      }

      if (!bestTri) return null;
      const avgU = (bestTri[0].u + bestTri[1].u + bestTri[2].u) / 3;
      const minCx = Math.min(bestTri[0].x, bestTri[1].x, bestTri[2].x);
      const maxCx = Math.max(bestTri[0].x, bestTri[1].x, bestTri[2].x);
      const minCy = Math.min(bestTri[0].y, bestTri[1].y, bestTri[2].y);
      const maxCy = Math.max(bestTri[0].y, bestTri[1].y, bestTri[2].y);

      // 3.75*u from finder center includes full 7-module finder + 0.25-module breathing margin
      const half = 3.75 * avgU;
      const x0 = (minCx - half) / scale;
      const x1 = (maxCx + half) / scale;
      const y0 = (minCy - half) / scale;
      const y1 = (maxCy + half) / scale;
      const side = Math.max(x1 - x0, y1 - y0);
      const mx = (x0 + x1) / 2;
      const my = (y0 + y1) / 2;
      return { x: mx - side / 2, y: my - side / 2, w: side, h: side };
    }

    // Pass 1: pure dark neutral pixels (ignores red/blue/teal bank headers)
    const neutralMask = buildDarkMask('neutral');
    const tri1 = findWithMask(neutralMask);
    if (tri1) return tri1;

    // Pass 2: luminance threshold (supports dark-blue/themed QR codes)
    const tri2 = findWithMask(buildDarkMask('luma'));
    if (tri2) return tri2;

    // Pass 3: dense dark-block fallback (for stylized dot QRs)
    const rowCounts = new Int32Array(sh);
    for (let y = 0; y < sh; y++) {
      let c = 0;
      const off = y * sw;
      for (let x = 0; x < sw; x++) if (neutralMask[off + x]) c++;
      rowCounts[y] = c;
    }
    const minRowDark = Math.max(12, Math.floor(sw * 0.1));
    let bestBand = null;
    let curStart = -1;
    let gap = 0;
    for (let y = 0; y < sh; y++) {
      if (rowCounts[y] >= minRowDark) {
        if (curStart === -1) curStart = y;
        gap = 0;
      } else if (curStart !== -1) {
        gap++;
        if (gap > Math.max(6, Math.round(sh * 0.02))) {
          const end = y - gap;
          if (!bestBand || end - curStart > bestBand.h) {
            bestBand = { y0: curStart, y1: end, h: end - curStart + 1 };
          }
          curStart = -1;
          gap = 0;
        }
      }
    }
    if (curStart !== -1) {
      const end = sh - 1 - gap;
      if (!bestBand || end - curStart > bestBand.h) {
        bestBand = { y0: curStart, y1: end, h: end - curStart + 1 };
      }
    }
    if (bestBand && bestBand.h > sh * 0.18) {
      let minX = sw;
      let maxX = 0;
      for (let y = bestBand.y0; y <= bestBand.y1; y++) {
        const off = y * sw;
        for (let x = 0; x < sw; x++) {
          if (neutralMask[off + x]) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
      const bw = maxX - minX + 1;
      const bh = bestBand.h;
      if (bw > sw * 0.2 && Math.max(bw, bh) / Math.min(bw, bh) < 1.35) {
        const side = Math.max(bw, bh) / scale;
        const mx = (minX + maxX + 1) / 2 / scale;
        const my = (bestBand.y0 + bestBand.y1 + 1) / 2 / scale;
        return { x: mx - side / 2, y: my - side / 2, w: side, h: side };
      }
    }

    return null;
  }

  // Client-side QR Uploader (auto-crops only QR square when Auto-crop is enabled, or fits cleanly as-is)
  function handleUploadedQr(file) {
    const autoCrop = el.optAutoCrop ? el.optAutoCrop.checked : true;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const out = document.createElement('canvas');
        const outSize = 420;
        out.width = outSize;
        out.height = outSize;
        const octx = out.getContext('2d');
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, outSize, outSize);

        const detected = autoCrop ? detectQrSquare(img) : null;
        if (detected) {
          const sx = Math.max(0, Math.floor(detected.x));
          const sy = Math.max(0, Math.floor(detected.y));
          const ex = Math.min(img.width, Math.ceil(detected.x + detected.w));
          const ey = Math.min(img.height, Math.ceil(detected.y + detected.h));
          const sw = Math.max(1, ex - sx);
          const sh = Math.max(1, ey - sy);
          const pad = Math.round(outSize * 0.055);
          const maxSide = outSize - pad * 2;
          const fit = Math.min(maxSide / sw, maxSide / sh);
          const dw = sw * fit;
          const dh = sh * fit;
          octx.drawImage(img, sx, sy, sw, sh, (outSize - dw) / 2, (outSize - dh) / 2, dw, dh);
        } else {
          // Fit full image cleanly without cutting anything off
          const pad = 12;
          const maxSide = outSize - pad * 2;
          const fit = Math.min(maxSide / img.width, maxSide / img.height);
          const dw = img.width * fit;
          const dh = img.height * fit;
          octx.drawImage(img, (outSize - dw) / 2, (outSize - dh) / 2, dw, dh);
        }

        state.customQrDataUrl = out.toDataURL('image/png');
        saveState();
        loadQrImage(() => {
          renderShareCanvas();
          showToast(detected ? 'QR auto-cropped cleanly!' : 'QR fitted & ready to share!');
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // Lightweight motion state (triggers purposeful, non-jarring animations)
  let hasRenderedOnce = false;
  const animateEnterIds = new Set();
  let flashPaidId = null;
  let flashPill = null;

  function pulseElement(node, cls) {
    if (!node) return;
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
  }

  // Update summary bar without losing focus
  function updateSummaryBar() {
    const sumU = state.participants.reduce((s, p) => s + toUnits(p.amount), 0);
    const totalU = toUnits(state.total);
    const divisor = Math.max(1, totalU);

    el.segmentedBar.innerHTML = state.participants
      .map((p) => {
        const w = (toUnits(p.amount) / divisor) * 100;
        return `<div class="bar-segment" style="width:${w}%;background:${p.color};" title="${esc(p.name)}: ${formatMoney(p.amount)}"></div>`;
      })
      .join('');

    el.allocationText.textContent = `Total Fixed: ${formatMoney(fromUnits(sumU))}`;

    const paidCount = state.participants.filter((p) => p.paid).length;
    const allPaid = state.participants.length > 0 && paidCount === state.participants.length;
    el.paidSummary.textContent = allPaid ? 'All Paid ✓' : `${paidCount} / ${state.participants.length} Paid`;
    el.paidSummary.classList.toggle('all-paid', allPaid);

    const anyPinned = state.participants.some((p) => p.pinned);
    el.btnUnlockAll.classList.toggle('hidden', !anyPinned);
  }

  function getExactPctMap() {
    const map = {};
    const totalU = toUnits(state.total);
    if (totalU <= 0 || !state.participants.length) {
      state.participants.forEach((p) => (map[p.id] = '0'));
      return map;
    }
    const tenths = distributeExact(1000, state.participants.map((p) => toUnits(p.amount)));
    state.participants.forEach((p, i) => {
      const val = tenths[i] / 10;
      map[p.id] = Number.isInteger(val) ? String(val) : val.toFixed(1);
    });
    return map;
  }

  // Sync card input values smoothly during slider drag / amount or pct typing
  function syncAllParticipantCards(activeId, activeField) {
    const pctMap = getExactPctMap();
    const info = cInfo();

    document.querySelectorAll('.person-card').forEach((card) => {
      const id = card.dataset.id;
      const p = state.participants.find((x) => x.id === id);
      if (!p) return;

      const amtInput = card.querySelector('[data-field="amount"]');
      const pctInput = card.querySelector('[data-field="pct"]');
      const slider = card.querySelector('[data-field="slider"]');
      const pinBtn = card.querySelector('[data-action="pin"]');

      if (!(id === activeId && activeField === 'amount') && amtInput) {
        amtInput.value = plainNumber(p.amount);
      }
      if (!(id === activeId && activeField === 'pct') && pctInput) {
        pctInput.value = pctMap[p.id] || '0';
      }
      if (slider) {
        const maxVal = Math.max(0.01, state.total || 1);
        slider.max = String(maxVal);
        slider.step = String(info.step);
        if (!(id === activeId && activeField === 'slider')) {
          slider.value = String(p.amount);
        }
        const fillPct = state.total > 0 ? Math.min(100, (p.amount / state.total) * 100) : 0;
        slider.style.background = `linear-gradient(to right, ${p.color} ${fillPct}%, var(--surface-subtle) ${fillPct}%)`;
      }
      if (pinBtn) {
        pinBtn.classList.toggle('pinned', p.pinned);
        pinBtn.textContent = p.pinned ? 'Pinned' : 'Auto';
      }
      card.classList.toggle('is-pinned', p.pinned);
    });

    updateSummaryBar();
  }

  function renderParticipants() {
    const info = cInfo();
    el.currencyPrefix.textContent = info.symbol;
    el.currencySelect.value = state.currency;
    el.countInput.value = state.participants.length;
    el.eventTitleInput.value = state.title;
    el.eventLocationInput.value = state.location || '';
    el.receiverNameInput.value = state.receiverName;
    if (el.thankYouInput) el.thankYouInput.value = state.thankYouNote ?? '';
    el.optShowPaid.checked = state.showPaidOnImage;
    syncQrOptionUi();

    if (document.activeElement !== el.totalInput) {
      el.totalInput.value = state.total > 0 ? plainNumber(state.total) : '';
    }

    const pctMap = getExactPctMap();
    const maxVal = Math.max(0.01, state.total || 1);
    const staggerAll = !hasRenderedOnce;

    const personSvg = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';
    const avatarInner = (name) => {
      const ch = (name || '').trim()[0];
      return ch ? esc(ch.toUpperCase()) : personSvg;
    };

    el.participantsList.innerHTML = state.participants
      .map((p, idx) => {
        const pctStr = pctMap[p.id] || '0';
        const fillPct = state.total > 0 ? Math.min(100, (p.amount / state.total) * 100) : 0;
        const dLabel = discountLabel(p);
        const activeHelps = getHelps(p);
        const hLabel = helpLabel(p);
        const activeExtras = getExtras(p);
        const eLabel = extraLabel(p);
        const isOpen = openDiscountId === p.id;
        const isHelpOpen = openHelpId === p.id;
        const isExtraOpen = openExtraId === p.id;
        const canRemove = state.participants.length > 1;
        const otherHelpers = state.participants.filter((x) => x.id !== p.id);
        const helpedIds = new Set(activeHelps.map((h) => h.by));
        const nextUnusedHelper = otherHelpers.find((x) => !helpedIds.has(x.id));
        const defaultHelperId = nextUnusedHelper ? nextUnusedHelper.id : (otherHelpers[0] ? otherHelpers[0].id : '');
        const enterCls = staggerAll || animateEnterIds.has(p.id) ? 'card-enter' : '';
        const paidCls = flashPaidId === p.id ? 'just-paid' : '';
        const pinPop = flashPill && flashPill.id === p.id && flashPill.action === 'pin' ? 'pop-anim' : '';
        const paidPop = flashPill && flashPill.id === p.id && flashPill.action === 'paid' ? 'pop-anim' : '';
        return `
          <article class="person-card ${p.pinned ? 'is-pinned' : ''} ${enterCls} ${paidCls}" data-id="${p.id}" style="--i:${staggerAll ? idx : 0};--person-color:${p.color};">
            <div class="person-top">
              <div class="avatar" style="background:${p.color};">${avatarInner(p.name)}</div>
              <input type="text" class="person-name-input" data-field="name" value="${esc(p.name)}" placeholder="Participant Name" aria-label="Participant name" />
              <div class="person-badges">
                <button type="button" class="pill-toggle ${p.pinned ? 'pinned' : ''} ${pinPop}" data-action="pin" title="Pin amount so adjusting others won't change this person">
                  ${p.pinned ? 'Pinned' : 'Auto'}
                </button>
                <button type="button" class="pill-toggle ${p.paid ? 'paid' : ''} ${paidPop}" data-action="paid" title="Mark as paid">
                  ${p.paid ? '✓ Paid' : 'Unpaid'}
                </button>
                ${canRemove ? `<button type="button" class="btn-remove-person" data-action="remove" title="Remove ${esc(p.name)}" aria-label="Remove ${esc(p.name)}">×</button>` : ''}
              </div>
            </div>

            <div class="person-values">
              <div class="input-box">
                <span class="input-affix">${info.symbol}</span>
                <input type="text" inputmode="decimal" class="num-input" data-field="amount" value="${plainNumber(p.amount)}" aria-label="Amount for ${esc(p.name)}" />
              </div>
              <div class="values-divider" aria-hidden="true"></div>
              <div class="input-box">
                <input type="text" inputmode="decimal" class="num-input pct-num-input" data-field="pct" value="${pctStr}" aria-label="Percentage for ${esc(p.name)}" />
                <span class="input-affix">%</span>
              </div>
            </div>

            <div class="discount-bar-row">
              <div class="card-tools-left">
                <button type="button" class="pill-toggle ${dLabel ? 'discounted' : ''}" data-action="toggle-discount" title="Split discount across everyone else">
                  ${dLabel ? `Discount: ${esc(dLabel)}` : '+ Discount'}
                </button>
                ${otherHelpers.length ? `
                  <button type="button" class="pill-toggle ${hLabel ? 'helped' : ''}" data-action="toggle-help" title="Share part or all of this bill with chosen friend(s) without affecting others">
                    ${hLabel ? esc(hLabel) : '+ Bill Share'}
                  </button>
                ` : ''}
                <button type="button" class="pill-toggle ${eLabel ? 'has-extra' : ''}" data-action="toggle-extra" title="Add an extra item with remark for this person">
                  ${eLabel ? esc(eLabel) : '+ Extra'}
                </button>
              </div>
              ${dLabel ? `<button type="button" class="text-link" data-action="clear-discount">Clear Discount</button>` : ''}
              ${hLabel ? `<button type="button" class="text-link" data-action="clear-help">Clear Share</button>` : ''}
              ${eLabel ? `<button type="button" class="text-link" data-action="clear-extra">Clear Extra</button>` : ''}
            </div>

            ${isOpen ? `
              <div class="discount-panel">
                <p class="help-hint">Discount Spreads the Difference Across All Other Unlocked Friends</p>
                <div class="discount-chips">
                  <button type="button" class="disc-chip ${p.discountType === 'pct' && p.discountValue === 25 ? 'active' : ''}" data-action="quick-discount" data-pct="25">25% Off</button>
                  <button type="button" class="disc-chip ${p.discountType === 'pct' && p.discountValue === 50 ? 'active' : ''}" data-action="quick-discount" data-pct="50">50% Off</button>
                  <button type="button" class="disc-chip ${p.discountType === 'pct' && p.discountValue === 100 ? 'active' : ''}" data-action="quick-discount" data-pct="100">Free</button>
                </div>
                <div class="discount-custom-row">
                  <input type="number" inputmode="decimal" min="0" step="any" class="disc-input" data-role="disc-val" value="${p.discountValue || ''}" placeholder="Custom Off" aria-label="Custom discount amount" />
                  <select class="disc-select" data-role="disc-type" aria-label="Discount type">
                    <option value="pct" ${p.discountType !== 'amt' ? 'selected' : ''}>% Off</option>
                    <option value="amt" ${p.discountType === 'amt' ? 'selected' : ''}>${info.symbol} Off</option>
                  </select>
                  <button type="button" class="btn btn-primary btn-xs" data-action="apply-custom-discount">Apply</button>
                </div>
              </div>
            ` : ''}

            ${isHelpOpen && otherHelpers.length ? `
              <div class="discount-panel help-panel">
                <p class="help-hint">Share Part or All with Chosen Friend(s) — Others Stay Untouched</p>
                ${activeHelps.length ? `
                  <div class="help-active-list">
                    ${activeHelps.map((h) => {
                      const ho = state.participants.find((x) => x.id === h.by);
                      return `<span class="help-active-chip">${esc(ho?.name || 'Friend')} -${formatMoney(h.amount)} <button type="button" class="help-chip-x" data-action="remove-one-help" data-helper-id="${h.by}" aria-label="Remove bill share">×</button></span>`;
                    }).join('')}
                  </div>
                ` : ''}
                <div class="helper-pick-label">Tap 1 or More Friends to Pay This Share:</div>
                <div class="helper-pick-list">
                  ${otherHelpers.map((h) => {
                    const sel = h.id === defaultHelperId;
                    return `<button type="button" class="helper-pick-chip ${sel ? 'selected' : ''}" data-action="toggle-helper-pick" data-helper-id="${h.id}"><span class="pick-check">${sel ? '✓' : '+'}</span>${esc(h.name || 'Friend')}</button>`;
                  }).join('')}
                </div>
                <div class="discount-chips">
                  <button type="button" class="disc-chip" data-action="quick-help" data-pct="25">Share 25%</button>
                  <button type="button" class="disc-chip" data-action="quick-help" data-pct="50">Share 50%</button>
                  <button type="button" class="disc-chip" data-action="quick-help" data-pct="100">Cover Rest</button>
                </div>
                <div class="discount-custom-row">
                  <input type="number" inputmode="decimal" min="0" step="any" class="disc-input" data-role="help-val" value="" placeholder="Amount to Share" aria-label="Custom bill share amount" />
                  <select class="disc-select" data-role="help-type" aria-label="Help amount type">
                    <option value="amt" selected>${info.symbol} Cover</option>
                    <option value="pct">% Cover</option>
                  </select>
                  <button type="button" class="btn btn-primary btn-xs" data-action="apply-custom-help">Add</button>
                </div>
              </div>
            ` : ''}

            ${isExtraOpen ? `
              <div class="discount-panel extra-panel">
                <p class="help-hint">Extra Amount Paid Only by This Person (With Optional Remark)</p>
                ${activeExtras.length ? `
                  <div class="help-active-list">
                    ${activeExtras.map((ex) => {
                      const noteTxt = ex.note ? ` · ${esc(ex.note)}` : '';
                      return `<span class="help-active-chip extra-active-chip">+${formatMoney(ex.amount)}${noteTxt} <button type="button" class="help-chip-x" data-action="remove-one-extra" data-extra-id="${ex.id}" aria-label="Remove extra item">×</button></span>`;
                    }).join('')}
                  </div>
                ` : ''}
                <div class="discount-custom-row">
                  <input type="number" inputmode="decimal" min="0" step="any" class="disc-input" data-role="extra-val" value="" placeholder="Amount (${info.symbol})" aria-label="Extra amount" />
                  <input type="text" maxlength="24" class="extra-note-input" data-role="extra-note" value="" placeholder="Remark (e.g. Drinks)" aria-label="Extra remark" />
                </div>
                <div class="discount-custom-row">
                  <select class="disc-select" data-role="extra-mode" aria-label="Extra calculation mode" style="flex:1;">
                    <option value="in" selected>In Bill (Total Fixed)</option>
                    <option value="add">+ Add on Top of Total</option>
                  </select>
                  <button type="button" class="btn btn-primary btn-xs" data-action="apply-extra">Add</button>
                </div>
              </div>
            ` : ''}
          </article>
        `;
      })
      .join('');

    hasRenderedOnce = true;
    animateEnterIds.clear();
    flashPaidId = null;
    flashPill = null;
    updateSummaryBar();
  }

  // Generate Crisp Modern Shareable Picture on Canvas (1080px wide PNG with Cropped QR ONLY)
  function drawRoundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function wrapCanvasLines(ctx, text, maxWidth, maxLines = 2) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const lines = [];
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const next = `${current} ${words[i]}`;
      if (ctx.measureText(next).width <= maxWidth) {
        current = next;
      } else {
        lines.push(current);
        current = words[i];
        if (lines.length === maxLines - 1) {
          const rest = words.slice(i).join(' ');
          let clipped = rest;
          while (ctx.measureText(clipped).width > maxWidth && clipped.length > 4) {
            clipped = clipped.slice(0, -1);
          }
          current = clipped !== rest ? `${clipped.trim()}…` : clipped;
          break;
        }
      }
    }
    lines.push(current);
    return lines.slice(0, maxLines);
  }

  function renderShareCanvas() {
    const canvas = el.shareCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const W = 1080;
    const padX = 76;
    const rowH = 112;
    const listH = state.participants.length * rowH;
    const qrBoxSize = 420;
    const fontStack = '"Plus Jakarta Sans", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';
    const hasLocation = Boolean(state.location && state.location.trim());
    const headerExtra = hasLocation ? 54 : 0;
    const headerBannerH = 248 + headerExtra;
    const headerH = 294 + headerExtra;
    const includeQr = state.includeQr !== false;
    const noteText = (state.thankYouNote || '').trim();
    ctx.font = `600 25px ${fontStack}`;
    const noteLines = noteText ? wrapCanvasLines(ctx, noteText, W - padX * 2 - 120, 2) : [];
    const noteBoxH = noteLines.length ? (noteLines.length === 1 ? 66 : 102) : 0;
    const bayTopEst = 452 + headerExtra + listH;
    let H;
    if (includeQr) {
      const bayHEst = qrBoxSize + (noteLines.length ? 236 + noteBoxH : 216);
      H = bayTopEst + bayHEst + 76;
    } else if (noteLines.length) {
      H = 534 + headerExtra + listH + noteBoxH;
    } else {
      H = 472 + headerExtra + listH;
    }

    canvas.width = W;
    canvas.height = H;

    const isDark = state.cardStyle === 'dark';
    const bgCard = isDark ? '#0b1626' : '#ffffff';
    const borderCol = isDark ? 'rgba(148, 182, 224, 0.20)' : 'rgba(11, 34, 66, 0.11)';
    const dividerCol = isDark ? 'rgba(148, 182, 224, 0.12)' : '#eaf1fa';
    const textMain = isDark ? '#f3f7fc' : '#07172c';
    const textMuted = isDark ? '#8ea4c2' : '#5d728c';

    // Calm porcelain-ice / obsidian outer backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    if (isDark) {
      bgGrad.addColorStop(0, '#040912');
      bgGrad.addColorStop(0.5, '#07111f');
      bgGrad.addColorStop(1, '#0a1729');
    } else {
      bgGrad.addColorStop(0, '#ddebfb');
      bgGrad.addColorStop(0.45, '#edf4fc');
      bgGrad.addColorStop(1, '#f8fbff');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Restrained executive radial light behind card
    const bloom = ctx.createRadialGradient(W * 0.5, 210, 60, W * 0.5, 250, 600);
    bloom.addColorStop(0, isDark ? 'rgba(30, 109, 224, 0.18)' : 'rgba(20, 86, 184, 0.10)');
    bloom.addColorStop(1, 'rgba(20, 86, 184, 0)');
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, W, H);

    // Main Executive Digital Payment Pass Card
    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0, 0, 0, 0.58)' : 'rgba(7, 23, 44, 0.12)';
    ctx.shadowBlur = 46;
    ctx.shadowOffsetY = 16;
    drawRoundRect(ctx, 44, 44, W - 88, H - 88, 42);
    ctx.fillStyle = bgCard;
    ctx.fill();
    ctx.restore();

    drawRoundRect(ctx, 44, 44, W - 88, H - 88, 42);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = borderCol;
    ctx.stroke();

    // Executive Midnight-to-Royal Sapphire Metallic Header Banner
    const headerGrad = ctx.createLinearGradient(44, 44, W - 44, 44 + headerBannerH);
    headerGrad.addColorStop(0, '#081b36');
    headerGrad.addColorStop(0.54, '#0f346b');
    headerGrad.addColorStop(1, '#1757b8');

    ctx.save();
    drawRoundRect(ctx, 44, 44, W - 88, headerBannerH, 42);
    ctx.clip();
    ctx.fillStyle = headerGrad;
    ctx.fillRect(44, 44, W - 88, headerBannerH);

    // Subtle brushed silk metallic highlight + precision concentric geometric arcs
    const sheen = ctx.createRadialGradient(W - 140, 40, 10, W - 140, 60, 320);
    sheen.addColorStop(0, 'rgba(130, 195, 255, 0.24)');
    sheen.addColorStop(1, 'rgba(130, 195, 255, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(W - 460, 0, 460, 360);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1.5;
    for (const r of [160, 235, 310]) {
      ctx.beginPath();
      ctx.arc(W - 96, 68, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Flatten bottom edge of header cleanly
    ctx.save();
    ctx.beginPath();
    ctx.rect(44, 44 + headerBannerH - 42, W - 88, 42);
    ctx.clip();
    ctx.fillStyle = headerGrad;
    ctx.fillRect(44, 44, W - 88, headerBannerH);
    ctx.restore();

    const todayStr = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

    // Top-left 3D Meal Split icon + frosted "MEAL SPLIT" badge + date/people meta
    const brandStartX = padX + 22;
    const brandPillY = 82;
    let brandPillX = brandStartX;
    if (appIconImg) {
      const icSize = 44;
      const icY = brandPillY - 4;
      ctx.save();
      ctx.shadowColor = 'rgba(10, 35, 80, 0.28)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;
      drawRoundRect(ctx, brandStartX, icY, icSize, icSize, 12);
      ctx.fillStyle = '#2584f4';
      ctx.fill();
      ctx.restore();

      ctx.save();
      drawRoundRect(ctx, brandStartX, icY, icSize, icSize, 12);
      ctx.clip();
      ctx.drawImage(appIconImg, brandStartX, icY, icSize, icSize);
      ctx.restore();

      drawRoundRect(ctx, brandStartX, icY, icSize, icSize, 12);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.stroke();

      brandPillX = brandStartX + icSize + 12;
    }

    ctx.font = `800 20px ${fontStack}`;
    const brandLabel = 'MEAL SPLIT';
    const brandPillW = ctx.measureText(brandLabel).width + 30;
    drawRoundRect(ctx, brandPillX, brandPillY, brandPillW, 36, 18);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.20)';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(brandLabel, brandPillX + brandPillW / 2, brandPillY + 19);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
    ctx.font = `600 23px ${fontStack}`;
    ctx.fillText(`${todayStr}  ·  ${state.participants.length} People`, brandPillX + brandPillW + 14, brandPillY + 19);
    ctx.textBaseline = 'alphabetic';

    // Meal Title
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 48px ${fontStack}`;
    const displayTitle = (state.title || 'Meal Split').slice(0, 24);
    ctx.fillText(displayTitle, padX + 22, 188);

    // Optional Location Frosted Pill
    if (hasLocation) {
      const locText = state.location.trim().slice(0, 38);
      ctx.font = `600 24px ${fontStack}`;
      const locTextW = ctx.measureText(locText).width;
      const locPillX = padX + 22;
      const locPillY = 212;
      const locPillW = Math.min(540, locTextW + 64);
      const locPillH = 44;

      drawRoundRect(ctx, locPillX, locPillY, locPillW, locPillH, 22);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.17)';
      ctx.fill();

      const pinX = locPillX + 24;
      const pinY = locPillY + 21;
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(pinX, pinY - 3, 7.5, Math.PI, 0, false);
      ctx.lineTo(pinX, pinY + 10);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(pinX, pinY - 3, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(locText, locPillX + 44, locPillY + locPillH / 2 + 1);
      ctx.textBaseline = 'alphabetic';
    }

    // Right-aligned Total Bill + 100% badge
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
    ctx.font = `700 22px ${fontStack}`;
    ctx.fillText('TOTAL BILL', W - padX - 22, 108);

    const totalText = formatMoney(state.total);
    let totalFontSize = 58;
    ctx.font = `800 ${totalFontSize}px ${fontStack}`;
    while (ctx.measureText(totalText).width > 335 && totalFontSize > 34) {
      totalFontSize -= 4;
      ctx.font = `800 ${totalFontSize}px ${fontStack}`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillText(totalText, W - padX - 22, 178);

    // Subtle "100% SPLIT" frosted micro-pill
    const badgeTxt = '100% SPLIT';
    ctx.font = `700 19px ${fontStack}`;
    const bW = ctx.measureText(badgeTxt).width + 26;
    const bX = W - padX - 22 - bW;
    const bY = 196;
    drawRoundRect(ctx, bX, bY, bW, 32, 16);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeTxt, bX + bW / 2, bY + 17);
    ctx.textBaseline = 'alphabetic';

    // Participants Breakdown
    let y = 320 + headerExtra;
    const pctMap = getExactPctMap();

    state.participants.forEach((p, i) => {
      const boxH = rowH - 8;

      if (i > 0) {
        ctx.strokeStyle = dividerCol;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(padX + 22, y - 4);
        ctx.lineTo(W - padX - 22, y - 4);
        ctx.stroke();
      }

      // Soft Squircle Avatar with gentle elevation
      const avatarX = padX + 22;
      const avatarY = y + (boxH - 58) / 2;
      ctx.save();
      ctx.shadowColor = isDark ? 'rgba(0,0,0,0.28)' : 'rgba(15, 37, 64, 0.15)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;
      drawRoundRect(ctx, avatarX, avatarY, 58, 58, 19);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = '#ffffff';
      ctx.font = `800 26px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((p.name.trim()[0] || String(i + 1)).toUpperCase(), avatarX + 29, avatarY + 30);

      // Participant Name
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = textMain;
      ctx.font = `700 34px ${fontStack}`;
      const cleanName = (p.name.trim() || `Friend ${i + 1}`).slice(0, 18);
      const nameX = padX + 100;
      ctx.fillText(cleanName, nameX, y + 46);

      // Prominent Emerald "✓ Paid" Pill Badge right next to Name
      if (state.showPaidOnImage && p.paid) {
        const nameW = ctx.measureText(cleanName).width;
        const paidLabel = '✓ Paid';
        ctx.font = `700 20px ${fontStack}`;
        const paidW = ctx.measureText(paidLabel).width + 24;
        const paidH = 30;
        const paidX = Math.min(nameX + nameW + 14, W - padX - 22 - 210 - paidW);
        const paidY = y + 20;
        drawRoundRect(ctx, paidX, paidY, paidW, paidH, 15);
        ctx.fillStyle = isDark ? 'rgba(16, 185, 129, 0.20)' : 'rgba(16, 185, 129, 0.14)';
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = isDark ? 'rgba(52, 211, 153, 0.35)' : 'rgba(16, 185, 129, 0.28)';
        ctx.stroke();
        ctx.fillStyle = isDark ? '#34d399' : '#059669';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(paidLabel, paidX + paidW / 2, paidY + paidH / 2 + 1);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
      }

      // Visual share bar under name
      const pctNum = parseFloat(pctMap[p.id] || '0');
      const barX = padX + 100;
      const barY = y + 67;
      const barW = 196;
      const barH = 10;
      drawRoundRect(ctx, barX, barY, barW, barH, 5);
      ctx.fillStyle = isDark ? '#1c324f' : '#e2effd';
      ctx.fill();
      if (pctNum > 0) {
        drawRoundRect(ctx, barX, barY, Math.max(12, (Math.min(100, pctNum) / 100) * barW), barH, 5);
        ctx.fillStyle = p.color;
        ctx.fill();
      }

      let tagX = barX + barW + 14;
      const dLabel = discountLabel(p);
      if (dLabel) {
        ctx.font = `700 20px ${fontStack}`;
        const dW = ctx.measureText(dLabel).width + 20;
        drawRoundRect(ctx, tagX, barY - 10, dW, 28, 14);
        ctx.fillStyle = isDark ? 'rgba(251, 191, 36, 0.18)' : 'rgba(245, 158, 11, 0.14)';
        ctx.fill();
        ctx.fillStyle = isDark ? '#fbbf24' : '#b45309';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(dLabel, tagX + dW / 2, barY + 5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        tagX += dW + 12;
      }

      const hLabel = helpLabel(p);
      if (hLabel) {
        ctx.font = `700 19px ${fontStack}`;
        const hW = ctx.measureText(hLabel).width + 20;
        drawRoundRect(ctx, tagX, barY - 10, hW, 28, 14);
        ctx.fillStyle = isDark ? 'rgba(56, 189, 248, 0.18)' : 'rgba(14, 165, 233, 0.13)';
        ctx.fill();
        ctx.fillStyle = isDark ? '#7dd3fc' : '#0369a1';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(hLabel, tagX + hW / 2, barY + 5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        tagX += hW + 12;
      }

      const eLabel = extraLabel(p);
      if (eLabel) {
        ctx.font = `700 19px ${fontStack}`;
        const eW = ctx.measureText(eLabel).width + 20;
        drawRoundRect(ctx, tagX, barY - 10, eW, 28, 14);
        ctx.fillStyle = isDark ? 'rgba(45, 212, 191, 0.16)' : 'rgba(15, 118, 110, 0.11)';
        ctx.fill();
        ctx.fillStyle = isDark ? '#5eead4' : '#0f766e';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(eLabel, tagX + eW / 2, barY + 5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        tagX += eW + 12;
      }

      // Exact Amount (top right)
      ctx.textAlign = 'right';
      ctx.fillStyle = textMain;
      ctx.font = `800 38px ${fontStack}`;
      ctx.fillText(formatMoney(p.amount), W - padX - 22, y + 46);

      // Sleek Percentage Pill Badge
      const pctLabel = `${pctMap[p.id] || '0'}%`;
      ctx.font = `700 22px ${fontStack}`;
      const pillTextW = ctx.measureText(pctLabel).width;
      const pillW = pillTextW + 26;
      const pillH = 34;
      const pillX = W - padX - 22 - pillW;
      const pillY = y + 57;
      drawRoundRect(ctx, pillX, pillY, pillW, pillH, 17);
      ctx.fillStyle = isDark ? 'rgba(78, 163, 255, 0.20)' : 'rgba(30, 125, 242, 0.10)';
      ctx.fill();

      ctx.fillStyle = isDark ? '#7cc2ff' : '#156ad6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pctLabel, pillX + pillW / 2, pillY + pillH / 2 + 1);
      ctx.textBaseline = 'alphabetic';

      y += rowH;
    });

    // Summary Verification Strip
    y += 10;
    drawRoundRect(ctx, padX + 12, y - 4, W - padX * 2 - 24, 62, 18);
    ctx.fillStyle = isDark ? '#102036' : '#f4f8fd';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = isDark ? 'rgba(148, 182, 224, 0.16)' : 'rgba(11, 34, 66, 0.08)';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = textMuted;
    ctx.font = `700 24px ${fontStack}`;
    ctx.fillText(`Total · ${state.participants.length} People · 100%`, padX + 36, y + 35);

    ctx.textAlign = 'right';
    ctx.fillStyle = textMain;
    ctx.font = `800 30px ${fontStack}`;
    ctx.fillText(formatMoney(state.total), W - padX - 36, y + 36);

    if (!includeQr && !noteLines.length) {
      return;
    }

    // Digital Ticket Perforation Notches + Dashed Tear Line
    y += 90;
    const notchR = 22;
    ctx.save();
    ctx.setLineDash([10, 12]);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(44 + notchR + 14, y);
    ctx.lineTo(W - 44 - notchR - 14, y);
    ctx.stroke();
    ctx.restore();

    // Left & Right ticket semi-circle cutouts matching backdrop
    const notchFill = isDark ? '#07111f' : '#e8f1fb';
    ctx.save();
    ctx.fillStyle = notchFill;
    ctx.beginPath();
    ctx.arc(44, y, notchR, -Math.PI / 2, Math.PI / 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(W - 44, y, notchR, Math.PI / 2, Math.PI * 1.5);
    ctx.fill();
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(44, y, notchR, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W - 44, y, notchR, Math.PI / 2, Math.PI * 1.5);
    ctx.stroke();
    ctx.restore();

    if (!includeQr) {
      // Clean Thank You note footer pill without QR bay
      const noteY = y + 34;
      const pillX = padX + 24;
      const pillW = W - padX * 2 - 48;
      drawRoundRect(ctx, pillX, noteY, pillW, noteBoxH, 20);
      ctx.fillStyle = isDark ? 'rgba(90, 163, 255, 0.12)' : '#f4f8fd';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = isDark ? 'rgba(148, 182, 224, 0.22)' : 'rgba(11, 34, 66, 0.09)';
      ctx.stroke();

      ctx.fillStyle = isDark ? '#9ec9ff' : '#0f346b';
      ctx.font = `600 25px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (noteLines.length === 1) {
        ctx.fillText(noteLines[0], W / 2, noteY + noteBoxH / 2 + 1);
      } else {
        ctx.fillText(noteLines[0], W / 2, noteY + 34);
        ctx.fillText(noteLines[1], W / 2, noteY + 69);
      }
      ctx.textBaseline = 'alphabetic';
      return;
    }

    // Executive Porcelain / Midnight QR Payment Showcase Bay
    const bayTop = y + 32;
    const bayH = H - 44 - bayTop - 32;
    drawRoundRect(ctx, padX + 8, bayTop, W - padX * 2 - 16, bayH, 32);
    ctx.fillStyle = isDark ? '#101f35' : '#f4f8fd';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = isDark ? 'rgba(148, 182, 224, 0.16)' : 'rgba(11, 34, 66, 0.08)';
    ctx.stroke();

    // Sleek "SCAN TO PAY" Pill Badge with Vector Scan Icon
    const scanPillW = 248;
    const scanPillH = 44;
    const scanPillX = (W - scanPillW) / 2;
    const scanPillY = bayTop + 28;
    drawRoundRect(ctx, scanPillX, scanPillY, scanPillW, scanPillH, 22);
    ctx.fillStyle = isDark ? 'rgba(90, 163, 255, 0.14)' : '#ffffff';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = isDark ? 'rgba(148, 182, 224, 0.26)' : 'rgba(11, 34, 66, 0.10)';
    ctx.stroke();

    // Mini vector scan brackets inside pill
    const icX = scanPillX + 28;
    const icY = scanPillY + 13;
    const icS = 18;
    ctx.save();
    ctx.strokeStyle = isDark ? '#5aa3ff' : '#1456b8';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(icX, icY + 5); ctx.lineTo(icX, icY); ctx.lineTo(icX + 5, icY);
    ctx.moveTo(icX + icS - 5, icY); ctx.lineTo(icX + icS, icY); ctx.lineTo(icX + icS, icY + 5);
    ctx.moveTo(icX, icY + icS - 5); ctx.lineTo(icX, icY + icS); ctx.lineTo(icX + 5, icY + icS);
    ctx.moveTo(icX + icS - 5, icY + icS); ctx.lineTo(icX + icS, icY + icS); ctx.lineTo(icX + icS, icY + icS - 5);
    ctx.stroke();
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isDark ? '#9ec9ff' : '#0f346b';
    ctx.font = `800 22px ${fontStack}`;
    ctx.fillText('SCAN TO PAY', icX + 30, scanPillY + scanPillH / 2 + 1);
    ctx.textBaseline = 'alphabetic';

    // Elevated Pure-White QR Frame with Precision Sapphire Corner Viewfinder Brackets
    const qrX = (W - qrBoxSize) / 2;
    const qrY = scanPillY + scanPillH + 34;

    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0,0,0,0.44)' : 'rgba(7, 23, 44, 0.10)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    drawRoundRect(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 30);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    drawRoundRect(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 30);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = isDark ? 'rgba(148, 182, 224, 0.28)' : 'rgba(11, 34, 66, 0.10)';
    ctx.stroke();

    // 4 Precision Sapphire Viewfinder Corner Brackets outside QR box
    const brOut = 14;
    const brLen = 36;
    const brRad = 22;
    const bx0 = qrX - brOut;
    const by0 = qrY - brOut;
    const bx1 = qrX + qrBoxSize + brOut;
    const by1 = qrY + qrBoxSize + brOut;
    ctx.save();
    ctx.strokeStyle = isDark ? '#5aa3ff' : '#1456b8';
    ctx.lineWidth = 4.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Top-Left
    ctx.beginPath();
    ctx.moveTo(bx0, by0 + brLen);
    ctx.arcTo(bx0, by0, bx0 + brLen, by0, brRad);
    ctx.lineTo(bx0 + brLen, by0);
    ctx.stroke();
    // Top-Right
    ctx.beginPath();
    ctx.moveTo(bx1 - brLen, by0);
    ctx.arcTo(bx1, by0, bx1, by0 + brLen, brRad);
    ctx.lineTo(bx1, by0 + brLen);
    ctx.stroke();
    // Bottom-Left
    ctx.beginPath();
    ctx.moveTo(bx0, by1 - brLen);
    ctx.arcTo(bx0, by1, bx0 + brLen, by1, brRad);
    ctx.lineTo(bx0 + brLen, by1);
    ctx.stroke();
    // Bottom-Right
    ctx.beginPath();
    ctx.moveTo(bx1 - brLen, by1);
    ctx.arcTo(bx1, by1, bx1, by1 - brLen, brRad);
    ctx.lineTo(bx1, by1 - brLen);
    ctx.stroke();
    ctx.restore();

    if (qrImageObj) {
      const innerPad = 22;
      ctx.drawImage(qrImageObj, qrX + innerPad, qrY + innerPad, qrBoxSize - innerPad * 2, qrBoxSize - innerPad * 2);
    }

    // Receiver label below QR
    const hasReceiver = Boolean(state.receiverName && state.receiverName.trim());
    const labelY = qrY + qrBoxSize + 64;
    if (hasReceiver) {
      ctx.textAlign = 'center';
      ctx.fillStyle = textMuted;
      ctx.font = `700 18px ${fontStack}`;
      ctx.fillText('PAY TO', W / 2, qrY + qrBoxSize + 36);

      ctx.fillStyle = textMain;
      ctx.font = `800 32px ${fontStack}`;
      ctx.fillText(state.receiverName.trim(), W / 2, labelY + 8);
    }

    // Thank you note footer pill
    if (noteLines.length) {
      const noteY = hasReceiver ? labelY + 36 : qrY + qrBoxSize + 38;
      const pillX = padX + 36;
      const pillW = W - padX * 2 - 72;
      drawRoundRect(ctx, pillX, noteY, pillW, noteBoxH, 22);
      ctx.fillStyle = isDark ? 'rgba(78, 163, 255, 0.14)' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = isDark ? 'rgba(92, 160, 240, 0.28)' : '#d2e6fc';
      ctx.stroke();

      ctx.fillStyle = isDark ? '#9ec9ff' : '#1b5cae';
      ctx.font = `600 25px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (noteLines.length === 1) {
        ctx.fillText(noteLines[0], W / 2, noteY + noteBoxH / 2 + 1);
      } else {
        ctx.fillText(noteLines[0], W / 2, noteY + 34);
        ctx.fillText(noteLines[1], W / 2, noteY + 69);
      }
      ctx.textBaseline = 'alphabetic';
    }
  }

  function buildSummaryText() {
    const pctMap = getExactPctMap();
    const lines = [
      `${state.title || 'Meal Split'} — Total: ${formatMoney(state.total)} (100%)`,
      ...(state.location && state.location.trim() ? [`Location: ${state.location.trim()}`] : []),
      '—'.repeat(24),
      ...state.participants.map((p) => {
        const mark = p.paid ? '✓' : '•';
        const tags = [discountLabel(p), helpLabel(p), extraLabel(p), p.paid ? 'Paid ✓' : ''].filter(Boolean);
        const tagStr = tags.length ? ` · ${tags.join(' · ')}` : '';
        return `${mark} ${p.name}: ${formatMoney(p.amount)} (${pctMap[p.id] || '0'}%${tagStr})`;
      })
    ];
    if (state.thankYouNote && state.thankYouNote.trim()) {
      lines.push('', state.thankYouNote.trim());
    }
    return lines.join('\n');
  }

  // Share Picture to Telegram (native Android share sheet with PNG file, or download fallback)
  async function shareCanvasImage() {
    renderShareCanvas();
    el.shareCanvas.toBlob(async (blob) => {
      if (!blob) return;
      const filename = `${(state.title || 'meal-split').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`;
      const file = new File([blob], filename, { type: 'image/png' });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({
            title: state.title || 'Meal Split',
            text: buildSummaryText(),
            files: [file]
          });
          showToast('Shared!');
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      downloadCanvasImage('Picture saved! Attach it in Telegram.');
    }, 'image/png');
  }

  function downloadCanvasImage(customToast) {
    renderShareCanvas();
    const link = document.createElement('a');
    const slug = (state.title || 'meal-split').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    link.download = `${slug}-${new Date().toISOString().slice(0, 10)}.png`;
    link.href = el.shareCanvas.toDataURL('image/png');
    link.click();
    showToast(customToast || 'Picture saved!');
  }

  function shareTextToTelegram() {
    const text = buildSummaryText();
    const tgUrl = `https://t.me/share/url?url=%20&text=${encodeURIComponent(text)}`;
    window.open(tgUrl, '_blank', 'noopener,noreferrer');
  }

  // Copy plain text breakdown
  async function copyTextSummary() {
    const text = buildSummaryText();
    try {
      await navigator.clipboard.writeText(text);
      showToast('Summary copied!');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('Summary copied!');
    }
  }

  // History
  function saveToHistory() {
    state.history.unshift({
      id: uid(),
      date: new Date().toISOString(),
      title: state.title || 'Meal Split',
      location: (state.location || '').trim(),
      currency: state.currency,
      total: state.total,
      participants: state.participants.map((p) => ({
        name: p.name,
        amount: p.amount,
        paid: p.paid,
        color: p.color
      }))
    });
    saveState();
    renderHistory();
    showToast('Saved to history');
  }

  function renderHistory() {
    if (!state.history.length) {
      el.historyList.innerHTML = `
        <div class="empty-state">
          <strong>No Saved Meals Yet</strong>
          Tap "Save to History" on the Split Tab to Remember Friend Groups and Bills.
        </div>
      `;
      return;
    }

    el.historyList.innerHTML = state.history
      .map((h) => {
        const d = new Date(h.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
        const locPart = h.location ? ` · ${esc(h.location)}` : '';
        return `
          <article class="item-card" data-history-id="${h.id}">
            <div class="item-card-header">
              <div>
                <h3 class="item-title">${esc(h.title)}</h3>
                <p class="item-sub">${d} · ${h.participants.length} People${locPart}</p>
              </div>
              <div class="item-amount">${formatMoney(h.total, h.currency)}</div>
            </div>
            <div class="tag-list">
              ${h.participants
                .map(
                  (p) => `
                  <span class="person-tag">
                    <span class="tag-dot" style="background:${p.color};"></span>
                    ${esc(p.name)}: ${formatMoney(p.amount, h.currency)}
                  </span>`
                )
                .join('')}
            </div>
            <div class="item-actions">
              <button type="button" class="btn btn-danger-ghost btn-sm" data-h-action="delete">Delete</button>
              <button type="button" class="btn btn-primary btn-sm" data-h-action="load">Load Group</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // Navigation
  function switchTab(tab) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
    const view = document.getElementById(`view-${tab}`);
    const nav = document.querySelector(`.nav-item[data-tab="${tab}"]`);
    if (view) view.classList.add('active');
    if (nav) nav.classList.add('active');
    if (tab === 'share') {
      renderShareCanvas();
      pulseElement(el.shareCanvas, 'pass-reveal');
    }
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Event Listeners
  el.todayBadge.textContent = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  el.eventTitleInput.addEventListener('input', (e) => {
    state.title = e.target.value;
    saveState();
  });

  el.eventLocationInput.addEventListener('input', (e) => {
    state.location = e.target.value;
    saveState();
  });

  el.currencySelect.addEventListener('change', (e) => {
    state.currency = e.target.value;
    rebalanceToTotal();
    saveState();
    renderParticipants();
    renderShareCanvas();
    renderHistory();
  });

  el.themeToggle.addEventListener('click', () => {
    state.theme = resolveTheme() === 'dark' ? 'light' : 'dark';
    saveState();
    applyTheme();
  });

  el.totalInput.addEventListener('input', (e) => {
    state.total = parseNumeric(e.target.value);
    rebalanceToTotal();
    saveState();
    syncAllParticipantCards(null, null);
  });

  el.totalInput.addEventListener('focus', () => {
    el.totalInput.value = editableNumber(state.total);
    el.totalInput.select();
  });

  el.totalInput.addEventListener('blur', () => {
    el.totalInput.value = state.total > 0 ? plainNumber(state.total) : '';
  });

  el.participantsList.addEventListener('focusin', (e) => {
    if (e.target.dataset.field !== 'amount') return;
    const card = e.target.closest('.person-card');
    const p = card && state.participants.find((x) => x.id === card.dataset.id);
    if (!p) return;
    e.target.value = editableNumber(p.amount);
    e.target.select();
  });

  el.participantsList.addEventListener('focusout', (e) => {
    if (e.target.dataset.field !== 'amount') return;
    const card = e.target.closest('.person-card');
    const p = card && state.participants.find((x) => x.id === card.dataset.id);
    if (!p) return;
    e.target.value = plainNumber(p.amount);
  });

  el.btnCountMinus.addEventListener('click', () => {
    setParticipantCount(state.participants.length - 1);
    renderParticipants();
    pulseElement(el.segmentedBar, 'bar-pulse');
  });

  el.btnCountPlus.addEventListener('click', () => {
    setParticipantCount(state.participants.length + 1);
    renderParticipants();
    pulseElement(el.segmentedBar, 'bar-pulse');
  });

  el.countInput.addEventListener('change', (e) => {
    setParticipantCount(parseInt(e.target.value, 10));
    renderParticipants();
    pulseElement(el.segmentedBar, 'bar-pulse');
  });

  el.btnResetEqual.addEventListener('click', () => {
    resetEqualSplit();
    renderParticipants();
    pulseElement(el.segmentedBar, 'bar-pulse');
    showToast('Split equally across everyone');
  });

  const btnClearAll = document.getElementById('btn-clear-all');
  if (btnClearAll) {
    btnClearAll.addEventListener('click', () => {
      clearAllBill();
      renderParticipants();
      pulseElement(el.segmentedBar, 'bar-pulse');
      showToast('Cleared bill — ready for a new meal');
    });
  }

  el.btnUnlockAll.addEventListener('click', () => {
    state.participants.forEach((p) => {
      p.pinned = false;
      p.discountType = null;
      p.discountValue = 0;
      p.discountBase = null;
      p.helps = [];
      p.extras = [];
    });
    openDiscountId = null;
    openHelpId = null;
    openExtraId = null;
    saveState();
    renderParticipants();
    showToast('All participants set to Auto');
  });

  // Participant Card Events
  el.participantsList.addEventListener('click', (e) => {
    const card = e.target.closest('.person-card');
    if (!card) return;
    const p = state.participants.find((x) => x.id === card.dataset.id);
    if (!p) return;
    const actionEl = e.target.closest('[data-action]');
    const act = actionEl?.dataset.action;
    if (!act) return;

    if (act === 'remove') {
      const removedName = removeParticipant(p.id);
      if (removedName) {
        renderParticipants();
        pulseElement(el.segmentedBar, 'bar-pulse');
        showToast(`Removed ${removedName}`);
      }
    } else if (act === 'pin') {
      p.pinned = !p.pinned;
      if (!p.pinned) {
        p.discountType = null;
        p.discountValue = 0;
        p.discountBase = null;
      }
      flashPill = { id: p.id, action: 'pin' };
      saveState();
      renderParticipants();
    } else if (act === 'paid') {
      p.paid = !p.paid;
      if (p.paid) flashPaidId = p.id;
      flashPill = { id: p.id, action: 'paid' };
      saveState();
      renderParticipants();
    } else if (act === 'toggle-discount') {
      openHelpId = null;
      openExtraId = null;
      openDiscountId = openDiscountId === p.id ? null : p.id;
      renderParticipants();
    } else if (act === 'clear-discount') {
      applyDiscount(p.id, null, 0);
      openDiscountId = null;
      renderParticipants();
      showToast(`Removed discount for ${p.name}`);
    } else if (act === 'quick-discount') {
      const pct = parseFloat(actionEl.dataset.pct) || 0;
      const ok = applyDiscount(p.id, 'pct', pct);
      if (ok) {
        openDiscountId = null;
        renderParticipants();
        pulseElement(el.segmentedBar, 'bar-pulse');
        showToast(`Applied ${pct >= 100 ? 'Free' : pct + '% Off'} to ${p.name}`);
      }
    } else if (act === 'apply-custom-discount') {
      const valEl = card.querySelector('[data-role="disc-val"]');
      const typeEl = card.querySelector('[data-role="disc-type"]');
      const val = parseFloat(valEl?.value) || 0;
      const type = typeEl?.value || 'pct';
      const ok = applyDiscount(p.id, val > 0 ? type : null, val);
      if (ok) {
        openDiscountId = null;
        renderParticipants();
        if (val > 0) {
          pulseElement(el.segmentedBar, 'bar-pulse');
          showToast(`Discount applied to ${p.name}`);
        }
      }
    } else if (act === 'toggle-help') {
      openDiscountId = null;
      openExtraId = null;
      openHelpId = openHelpId === p.id ? null : p.id;
      renderParticipants();
    } else if (act === 'clear-help') {
      applyHelpPay(p.id, null, null, 0);
      openHelpId = null;
      renderParticipants();
      pulseElement(el.segmentedBar, 'bar-pulse');
      showToast(`Cleared bill share for ${p.name}`);
    } else if (act === 'remove-one-help') {
      const helperId = actionEl.dataset.helperId;
      applyHelpPay(p.id, helperId, null, 0);
      renderParticipants();
      pulseElement(el.segmentedBar, 'bar-pulse');
      showToast('Removed bill share');
    } else if (act === 'toggle-helper-pick') {
      const isNowSelected = actionEl.classList.toggle('selected');
      const chk = actionEl.querySelector('.pick-check');
      if (chk) chk.textContent = isNowSelected ? '✓' : '+';
    } else if (act === 'quick-help') {
      const helperIds = [...card.querySelectorAll('.helper-pick-chip.selected')].map((b) => b.dataset.helperId);
      const pct = parseFloat(actionEl.dataset.pct) || 0;
      const res = applyHelpPay(p.id, helperIds, 'pct', pct);
      if (res && res.applied) {
        openHelpId = null;
        renderParticipants();
        pulseElement(el.segmentedBar, 'bar-pulse');
        showToast(`${res.helperName} shared ${formatMoney(res.amount)} for ${p.name}`);
      }
    } else if (act === 'apply-custom-help') {
      const helperIds = [...card.querySelectorAll('.helper-pick-chip.selected')].map((b) => b.dataset.helperId);
      const val = parseFloat(card.querySelector('[data-role="help-val"]')?.value) || 0;
      const mode = card.querySelector('[data-role="help-type"]')?.value || 'amt';
      const res = applyHelpPay(p.id, helperIds, val > 0 ? mode : null, val);
      if (res && res.applied) {
        openHelpId = null;
        renderParticipants();
        pulseElement(el.segmentedBar, 'bar-pulse');
        showToast(`${res.helperName} shared ${formatMoney(res.amount)} for ${p.name}`);
      }
    } else if (act === 'toggle-extra') {
      openDiscountId = null;
      openHelpId = null;
      openExtraId = openExtraId === p.id ? null : p.id;
      renderParticipants();
    } else if (act === 'clear-extra') {
      removeExtraItem(p.id, null);
      openExtraId = null;
      renderParticipants();
      pulseElement(el.segmentedBar, 'bar-pulse');
      showToast(`Cleared extra for ${p.name}`);
    } else if (act === 'remove-one-extra') {
      const extraId = actionEl.dataset.extraId;
      removeExtraItem(p.id, extraId);
      renderParticipants();
      pulseElement(el.segmentedBar, 'bar-pulse');
      showToast('Removed extra item');
    } else if (act === 'apply-extra') {
      const val = parseFloat(card.querySelector('[data-role="extra-val"]')?.value) || 0;
      const note = card.querySelector('[data-role="extra-note"]')?.value || '';
      const mode = card.querySelector('[data-role="extra-mode"]')?.value || 'in';
      const res = addExtraItem(p.id, val, note, mode);
      if (res) {
        openExtraId = null;
        renderParticipants();
        pulseElement(el.segmentedBar, 'bar-pulse');
        const noteTxt = res.note ? ` (${res.note})` : '';
        showToast(`Added +${formatMoney(res.amount)}${noteTxt} to ${p.name}`);
      }
    }
  });

  el.participantsList.addEventListener('input', (e) => {
    const card = e.target.closest('.person-card');
    if (!card) return;
    const p = state.participants.find((x) => x.id === card.dataset.id);
    if (!p) return;
    const field = e.target.dataset.field;

    if (field === 'name') {
      p.name = e.target.value;
      const avatar = card.querySelector('.avatar');
      if (avatar) {
        const ch = (p.name || '').trim()[0];
        avatar.innerHTML = ch
          ? esc(ch.toUpperCase())
          : '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';
      }
      saveState();
    } else if (field === 'slider') {
      const val = parseFloat(e.target.value) || 0;
      p.discountType = null;
      p.discountValue = 0;
      p.helps = [];
      p.extras = [];
      adjustParticipantAmount(p.id, val, true);
      syncAllParticipantCards(p.id, 'slider');
    } else if (field === 'amount') {
      const val = parseNumeric(e.target.value);
      p.discountType = null;
      p.discountValue = 0;
      p.discountBase = null;
      p.helps = [];
      p.extras = [];
      adjustParticipantAmount(p.id, val, true);
      syncAllParticipantCards(p.id, 'amount');
    } else if (field === 'pct') {
      const pctVal = Math.max(0, Math.min(100, parseNumeric(e.target.value)));
      const newAmt = (state.total * pctVal) / 100;
      p.discountType = null;
      p.discountValue = 0;
      p.discountBase = null;
      p.helps = [];
      p.extras = [];
      adjustParticipantAmount(p.id, newAmt, true);
      syncAllParticipantCards(p.id, 'pct');
    }
  });

  // Share & Action Buttons
  document.getElementById('btn-open-share').addEventListener('click', () => switchTab('share'));
  document.getElementById('btn-save-history').addEventListener('click', saveToHistory);
  document.getElementById('btn-copy-summary').addEventListener('click', copyTextSummary);
  document.getElementById('btn-share-native').addEventListener('click', shareCanvasImage);
  document.getElementById('btn-download-img').addEventListener('click', () => downloadCanvasImage());
  document.getElementById('btn-telegram-text').addEventListener('click', shareTextToTelegram);

  document.getElementById('btn-upload-qr').addEventListener('click', () => el.qrFileInput.click());
  el.qrFileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleUploadedQr(file);
    e.target.value = '';
  });

  if (el.btnResetQr) {
    el.btnResetQr.addEventListener('click', () => {
      state.customQrDataUrl = null;
      saveState();
      loadQrImage(() => {
        renderShareCanvas();
        showToast('Restored your default QR');
      });
    });
  }

  el.receiverNameInput.addEventListener('input', (e) => {
    state.receiverName = e.target.value;
    saveState();
    renderShareCanvas();
  });

  if (el.thankYouInput) {
    el.thankYouInput.addEventListener('input', (e) => {
      state.thankYouNote = e.target.value;
      saveState();
      renderShareCanvas();
    });
  }

  if (el.optIncludeQr) {
    el.optIncludeQr.addEventListener('change', (e) => {
      state.includeQr = e.target.checked;
      saveState();
      syncQrOptionUi();
      renderShareCanvas();
    });
  }

  el.optShowPaid.addEventListener('change', (e) => {
    state.showPaidOnImage = e.target.checked;
    saveState();
    renderShareCanvas();
  });

  document.querySelectorAll('.seg-btn[data-card-style]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cardStyle = btn.dataset.cardStyle;
      saveState();
      document.querySelectorAll('.seg-btn[data-card-style]').forEach((b) =>
        b.classList.toggle('active', b.dataset.cardStyle === state.cardStyle)
      );
      renderShareCanvas();
    });
  });

  // History List Delegation
  el.historyList.addEventListener('click', (e) => {
    const card = e.target.closest('[data-history-id]');
    const act = e.target.closest('[data-h-action]')?.dataset.hAction;
    if (!card || !act) return;
    const item = state.history.find((x) => x.id === card.dataset.historyId);
    if (!item) return;

    if (act === 'load') {
      state.title = item.title;
      state.location = item.location || '';
      state.currency = item.currency;
      state.total = item.total;
      state.participants = item.participants.map((p, i) => ({
        id: uid(),
        name: p.name,
        amount: p.amount,
        pinned: false,
        paid: false,
        color: p.color || AVATAR_COLORS[i % AVATAR_COLORS.length]
      }));
      rebalanceToTotal();
      saveState();
      renderParticipants();
      switchTab('split');
      showToast(`Loaded "${item.title}"`);
    } else if (act === 'delete') {
      state.history = state.history.filter((x) => x.id !== item.id);
      saveState();
      renderHistory();
      showToast('Removed from history');
    }
  });

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    el.installBanner.classList.remove('hidden');
  });

  el.btnInstallNow.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    el.installBanner.classList.add('hidden');
    if (outcome === 'accepted') showToast('Installing Meal Split...');
  });

  el.btnInstallDismiss.addEventListener('click', () => el.installBanner.classList.add('hidden'));
  window.addEventListener('appinstalled', () => {
    el.installBanner.classList.add('hidden');
    showToast('Installed on your Samsung!');
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Init
  applyTheme();
  rebalanceToTotal();
  renderParticipants();
  renderHistory();
  document.querySelectorAll('.seg-btn[data-card-style]').forEach((b) =>
    b.classList.toggle('active', b.dataset.cardStyle === state.cardStyle)
  );
  loadQrImage(() => renderShareCanvas());
})();
