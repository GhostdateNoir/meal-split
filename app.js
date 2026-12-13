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
      showPaidOnImage: false,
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
      return Object.assign(defaultState(), parsed);
    } catch {
      return defaultState();
    }
  }

  let state = loadState();
  let deferredInstallPrompt = null;
  let toastTimer = null;
  let qrImageObj = null;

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

  function discountLabel(p) {
    if (!p || !p.discountType || !p.discountValue || p.discountValue <= 0) return '';
    if (p.discountType === 'pct') {
      return p.discountValue >= 100 ? 'Free' : `${p.discountValue}% off`;
    }
    return `-${formatMoney(p.discountValue)}`;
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
      p.amount = fromUnits(shares[idx]);
    });
    openDiscountId = null;
    saveState();
  }

  function rebalanceToTotal() {
    const n = state.participants.length;
    if (!n) return;
    const totalU = toUnits(state.total);
    const equalShare = state.total / n;

    // Keep discounted participants synced to the current total's equal share
    state.participants.forEach((p) => {
      if (p.discountType === 'pct' && p.discountValue > 0) {
        p.pinned = true;
        p.amount = fromUnits(toUnits(equalShare * (1 - Math.min(100, p.discountValue) / 100)));
      } else if (p.discountType === 'amt' && p.discountValue > 0) {
        p.pinned = true;
        p.amount = fromUnits(toUnits(Math.max(0, equalShare - p.discountValue)));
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
    const weights = unlocked.map((p) => toUnits(p.amount));
    const shares = distributeExact(remU, weights);
    unlocked.forEach((p, i) => (p.amount = fromUnits(shares[i])));
  }

  function applyDiscount(personId, type, rawValue) {
    const p = state.participants.find((x) => x.id === personId);
    if (!p) return;
    const n = state.participants.length;
    if (n <= 1) {
      showToast('Add another participant to discount someone');
      return;
    }

    const val = parseFloat(rawValue) || 0;
    if (!type || val <= 0) {
      p.discountType = null;
      p.discountValue = 0;
      p.pinned = false;
      rebalanceToTotal();
      saveState();
      return;
    }

    const equalShare = state.total / n;
    if (type === 'pct') {
      const clamped = Math.max(0, Math.min(100, Math.round(val * 10) / 10));
      p.discountType = 'pct';
      p.discountValue = clamped;
      const discountedAmt = equalShare * (1 - clamped / 100);
      adjustParticipantAmount(personId, discountedAmt, true);
    } else if (type === 'amt') {
      const clamped = Math.max(0, val);
      p.discountType = 'amt';
      p.discountValue = clamped;
      const discountedAmt = Math.max(0, equalShare - clamped);
      adjustParticipantAmount(personId, discountedAmt, true);
    }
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
        showToast('All others are pinned — tap "Unlock all" to adjust');
      }
      target.amount = fromUnits(maxU);
      saveState();
      return;
    }

    const maxAllowedU = Math.max(0, totalU - lockedOthersSumU);
    const clampedU = Math.max(0, Math.min(maxAllowedU, toUnits(newRawAmount)));
    target.amount = fromUnits(clampedU);

    const remainingU = totalU - lockedOthersSumU - clampedU;
    const otherWeights = others.map((p) => toUnits(p.amount));
    const newOtherShares = distributeExact(remainingU, otherWeights);
    others.forEach((p, i) => {
      p.amount = fromUnits(newOtherShares[i]);
    });

    saveState();
  }

  function setParticipantCount(newCount) {
    const count = Math.max(1, Math.min(20, Math.round(newCount) || 1));
    const current = state.participants.length;
    if (count > current) {
      for (let i = current; i < count; i++) {
        state.participants.push({
          id: uid(),
          name: `Friend ${i + 1}`,
          amount: 0,
          pinned: false,
          paid: false,
          color: AVATAR_COLORS[i % AVATAR_COLORS.length]
        });
      }
      resetEqualSplit();
    } else if (count < current) {
      state.participants = state.participants.slice(0, count);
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
    optAutoCrop: document.getElementById('opt-auto-crop'),
    optShowPaid: document.getElementById('opt-show-paid'),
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
    el.themeColorMeta.setAttribute('content', active === 'dark' ? '#08101c' : '#2b88f6');
  }

  function syncQrResetButton() {
    if (el.btnResetQr) {
      el.btnResetQr.classList.toggle('hidden', !state.customQrDataUrl);
    }
  }

  // Load QR Image (default cropped ABA KHQR or user uploaded QR)
  function loadQrImage(callback) {
    syncQrResetButton();
    const src = state.customQrDataUrl || window.DEFAULT_QR_DATA_URL || './assets/qr-code.png';
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      qrImageObj = img;
      if (callback) callback();
    };
    img.onerror = () => {
      if (src !== './assets/qr-code.png') {
        img.src = './assets/qr-code.png';
      }
    };
    img.src = src;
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

        if (!autoCrop) {
          const pad = 12;
          const maxSide = outSize - pad * 2;
          const scale = Math.min(maxSide / img.width, maxSide / img.height);
          const dw = img.width * scale;
          const dh = img.height * scale;
          octx.drawImage(img, (outSize - dw) / 2, (outSize - dh) / 2, dw, dh);
        } else {
          const tmp = document.createElement('canvas');
          tmp.width = img.width;
          tmp.height = img.height;
          const tctx = tmp.getContext('2d', { willReadFrequently: true });
          tctx.drawImage(img, 0, 0);

          const isTallCard = img.height > img.width * 1.15;
          const yStart = isTallCard ? Math.floor(img.height * 0.30) : Math.floor(img.height * 0.04);
          const yEnd = isTallCard ? Math.floor(img.height * 0.76) : Math.floor(img.height * 0.96);
          const xStart = isTallCard ? Math.floor(img.width * 0.16) : Math.floor(img.width * 0.04);
          const xEnd = isTallCard ? Math.floor(img.width * 0.84) : Math.floor(img.width * 0.96);

          const region = tctx.getImageData(xStart, yStart, xEnd - xStart, yEnd - yStart);
          const d = region.data;
          const rw = region.width;
          const rh = region.height;

          let minX = rw, maxX = 0, minY = rh, maxY = 0;
          let found = false;
          for (let y = 0; y < rh; y++) {
            for (let x = 0; x < rw; x++) {
              const idx = (y * rw + x) * 4;
              if (d[idx] < 65 && d[idx + 1] < 65 && d[idx + 2] < 65) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                found = true;
              }
            }
          }

          if (found && maxX - minX > 40 && maxY - minY > 40) {
            const sx = xStart + minX;
            const sy = yStart + minY;
            const sw = maxX - minX + 1;
            const sh = maxY - minY + 1;
            const side = Math.max(sw, sh);
            const pad = Math.round(outSize * 0.055);
            const drawSize = outSize - pad * 2;
            octx.drawImage(img, sx - (side - sw) / 2, sy - (side - sh) / 2, side, side, pad, pad, drawSize, drawSize);
          } else {
            const side = Math.min(img.width, img.height);
            const sx = (img.width - side) / 2;
            const sy = (img.height - side) / 2;
            octx.drawImage(img, sx, sy, side, side, 20, 20, outSize - 40, outSize - 40);
          }
        }

        state.customQrDataUrl = out.toDataURL('image/png');
        saveState();
        loadQrImage(() => {
          renderShareCanvas();
          showToast(autoCrop ? 'QR cropped & ready to share!' : 'QR uploaded & ready to share!');
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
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

    el.allocationText.textContent = `Total fixed: ${formatMoney(fromUnits(sumU))}`;

    const paidCount = state.participants.filter((p) => p.paid).length;
    el.paidSummary.textContent = `${paidCount} / ${state.participants.length} paid`;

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
    el.optShowPaid.checked = state.showPaidOnImage;

    if (document.activeElement !== el.totalInput) {
      el.totalInput.value = state.total > 0 ? plainNumber(state.total) : '';
    }

    const pctMap = getExactPctMap();
    const maxVal = Math.max(0.01, state.total || 1);

    el.participantsList.innerHTML = state.participants
      .map((p) => {
        const initial = (p.name.trim()[0] || '?').toUpperCase();
        const pctStr = pctMap[p.id] || '0';
        const fillPct = state.total > 0 ? Math.min(100, (p.amount / state.total) * 100) : 0;
        const dLabel = discountLabel(p);
        const isOpen = openDiscountId === p.id;
        return `
          <article class="person-card ${p.pinned ? 'is-pinned' : ''}" data-id="${p.id}">
            <div class="person-top">
              <div class="avatar" style="background:${p.color};">${esc(initial)}</div>
              <input type="text" class="person-name-input" data-field="name" value="${esc(p.name)}" placeholder="Participant name" aria-label="Participant name" />
              <div class="person-badges">
                <button type="button" class="pill-toggle ${p.pinned ? 'pinned' : ''}" data-action="pin" title="Pin amount so adjusting others won't change this person">
                  ${p.pinned ? 'Pinned' : 'Auto'}
                </button>
                <button type="button" class="pill-toggle ${p.paid ? 'paid' : ''}" data-action="paid" title="Mark as paid">
                  ${p.paid ? '✓ Paid' : 'Unpaid'}
                </button>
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

            <div class="slider-row">
              <input
                type="range"
                min="0"
                max="${maxVal}"
                step="${info.step}"
                value="${p.amount}"
                class="share-slider"
                data-field="slider"
                style="--thumb-color:${p.color};background:linear-gradient(to right, ${p.color} ${fillPct}%, var(--surface-subtle) ${fillPct}%);"
                aria-label="Adjust amount for ${esc(p.name)}"
              />
            </div>

            <div class="discount-bar-row">
              <button type="button" class="pill-toggle ${dLabel ? 'discounted' : ''}" data-action="toggle-discount">
                ${dLabel ? `Discount: ${esc(dLabel)}` : '+ Discount'}
              </button>
              ${dLabel ? `<button type="button" class="text-link" data-action="clear-discount">Remove</button>` : ''}
            </div>

            ${isOpen ? `
              <div class="discount-panel">
                <div class="discount-chips">
                  <button type="button" class="disc-chip ${p.discountType === 'pct' && p.discountValue === 25 ? 'active' : ''}" data-action="quick-discount" data-pct="25">25% off</button>
                  <button type="button" class="disc-chip ${p.discountType === 'pct' && p.discountValue === 50 ? 'active' : ''}" data-action="quick-discount" data-pct="50">50% off</button>
                  <button type="button" class="disc-chip ${p.discountType === 'pct' && p.discountValue === 100 ? 'active' : ''}" data-action="quick-discount" data-pct="100">Free</button>
                </div>
                <div class="discount-custom-row">
                  <input type="number" inputmode="decimal" min="0" step="any" class="disc-input" data-role="disc-val" value="${p.discountValue || ''}" placeholder="Custom off" aria-label="Custom discount amount" />
                  <select class="disc-select" data-role="disc-type" aria-label="Discount type">
                    <option value="pct" ${p.discountType !== 'amt' ? 'selected' : ''}>% off</option>
                    <option value="amt" ${p.discountType === 'amt' ? 'selected' : ''}>${info.symbol} off</option>
                  </select>
                  <button type="button" class="btn btn-primary btn-xs" data-action="apply-custom-discount">Apply</button>
                </div>
              </div>
            ` : ''}
          </article>
        `;
      })
      .join('');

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

  function renderShareCanvas() {
    const canvas = el.shareCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const W = 1080;
    const padX = 76;
    const rowH = 110;
    const listH = state.participants.length * rowH;
    const qrBoxSize = 420;
    const hasLocation = Boolean(state.location && state.location.trim());
    const headerExtra = hasLocation ? 38 : 0;
    const headerBannerH = 224 + headerExtra;
    const headerH = 268 + headerExtra;
    const qrSectionH = qrBoxSize + 224;
    const H = headerH + listH + qrSectionH + 120;

    canvas.width = W;
    canvas.height = H;

    const isDark = state.cardStyle === 'dark';
    const bgCard = isDark ? '#111e30' : '#ffffff';
    const borderCol = isDark ? '#263d5c' : '#d6e7fb';
    const dividerCol = isDark ? 'rgba(92, 134, 186, 0.22)' : '#e7f1fd';
    const textMain = isDark ? '#f0f7ff' : '#0c223d';
    const textMuted = isDark ? '#8eaad0' : '#5a7494';

    // Soft atmospheric outer backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    if (isDark) {
      bgGrad.addColorStop(0, '#071221');
      bgGrad.addColorStop(1, '#0d1d33');
    } else {
      bgGrad.addColorStop(0, '#dceeff');
      bgGrad.addColorStop(0.55, '#edf6ff');
      bgGrad.addColorStop(1, '#f7fbff');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Main receipt card with soft elevated shadow
    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(24, 78, 152, 0.11)';
    ctx.shadowBlur = 42;
    ctx.shadowOffsetY = 14;
    drawRoundRect(ctx, 44, 44, W - 88, H - 88, 44);
    ctx.fillStyle = bgCard;
    ctx.fill();
    ctx.restore();

    drawRoundRect(ctx, 44, 44, W - 88, H - 88, 44);
    ctx.lineWidth = 2;
    ctx.strokeStyle = borderCol;
    ctx.stroke();

    // Top Modern Light Blue Header Banner
    const headerGrad = ctx.createLinearGradient(44, 44, W - 44, 44 + headerBannerH);
    headerGrad.addColorStop(0, '#4ca8ff');
    headerGrad.addColorStop(1, '#2171e5');

    ctx.save();
    drawRoundRect(ctx, 44, 44, W - 88, headerBannerH, 44);
    ctx.clip();
    ctx.fillStyle = headerGrad;
    ctx.fillRect(44, 44, W - 88, headerBannerH);

    // Subtle soft translucent geometric circles for airy modern depth
    ctx.beginPath();
    ctx.arc(W - 110, 62, 160, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(W - 230, headerBannerH + 56, 130, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.fill();
    ctx.restore();

    // Flatten bottom edge of banner cleanly
    ctx.save();
    ctx.beginPath();
    ctx.rect(44, 44 + headerBannerH - 44, W - 88, 44);
    ctx.clip();
    ctx.fillStyle = headerGrad;
    ctx.fillRect(44, 44, W - 88, headerBannerH);
    ctx.restore();

    const fontStack = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif';
    const todayStr = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

    // Title & Date
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.font = `700 25px ${fontStack}`;
    ctx.textAlign = 'left';
    ctx.fillText(todayStr.toUpperCase() + `  ·  ${state.participants.length} PEOPLE`, padX + 22, 114);

    ctx.fillStyle = '#ffffff';
    ctx.font = `800 46px ${fontStack}`;
    const displayTitle = (state.title || 'Meal Split').slice(0, 26);
    ctx.fillText(displayTitle, padX + 22, 174);

    if (hasLocation) {
      const pinX = padX + 33;
      const pinY = 219;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.arc(pinX, pinY - 3, 8.5, Math.PI, 0, false);
      ctx.lineTo(pinX, pinY + 11);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(pinX, pinY - 3, 2.8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.font = `600 26px ${fontStack}`;
      ctx.fillText(state.location.trim().slice(0, 42), padX + 54, 228);
    }

    // Total Amount on right side of header (auto-fit width cleanly)
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.84)';
    ctx.font = `700 24px ${fontStack}`;
    ctx.fillText('TOTAL BILL (100%)', W - padX - 22, 114);

    const totalText = formatMoney(state.total);
    let totalFontSize = 56;
    ctx.font = `800 ${totalFontSize}px ${fontStack}`;
    while (ctx.measureText(totalText).width > 330 && totalFontSize > 34) {
      totalFontSize -= 4;
      ctx.font = `800 ${totalFontSize}px ${fontStack}`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillText(totalText, W - padX - 22, 180);

    // Participants Breakdown (Clean hairline list)
    let y = 294 + headerExtra;
    const pctMap = getExactPctMap();

    state.participants.forEach((p, i) => {
      const boxH = rowH - 8;

      // Subtle hairline divider between rows
      if (i > 0) {
        ctx.strokeStyle = dividerCol;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(padX + 22, y - 4);
        ctx.lineTo(W - padX - 22, y - 4);
        ctx.stroke();
      }

      // Soft Squircle Avatar
      const avatarX = padX + 22;
      const avatarY = y + (boxH - 56) / 2;
      drawRoundRect(ctx, avatarX, avatarY, 56, 56, 18);
      ctx.fillStyle = p.color;
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = `800 26px ${fontStack}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((p.name.trim()[0] || '?').toUpperCase(), avatarX + 28, avatarY + 29);

      // Participant Name
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = textMain;
      ctx.font = `700 34px ${fontStack}`;
      const cleanName = (p.name.trim() || `Friend ${i + 1}`).slice(0, 18);
      ctx.fillText(cleanName, padX + 98, y + 46);

      // Visual share bar under name
      const pctNum = parseFloat(pctMap[p.id] || '0');
      const barX = padX + 98;
      const barY = y + 66;
      const barW = 195;
      const barH = 9;
      drawRoundRect(ctx, barX, barY, barW, barH, 5);
      ctx.fillStyle = isDark ? '#1e334f' : '#e1effd';
      ctx.fill();
      if (pctNum > 0) {
        drawRoundRect(ctx, barX, barY, Math.max(10, (Math.min(100, pctNum) / 100) * barW), barH, 5);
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

      if (state.showPaidOnImage && p.paid) {
        ctx.fillStyle = '#10b981';
        ctx.font = `700 22px ${fontStack}`;
        ctx.fillText('Paid ✓', tagX, barY + 11);
      }

      // Exact Amount (top right)
      ctx.textAlign = 'right';
      ctx.fillStyle = textMain;
      ctx.font = `800 37px ${fontStack}`;
      ctx.fillText(formatMoney(p.amount), W - padX - 22, y + 46);

      // Clear Percentage Pill Badge (bottom right under amount)
      const pctLabel = `${pctMap[p.id] || '0'}%`;
      ctx.font = `700 23px ${fontStack}`;
      const pillTextW = ctx.measureText(pctLabel).width;
      const pillW = pillTextW + 26;
      const pillH = 34;
      const pillX = W - padX - 22 - pillW;
      const pillY = y + 56;
      drawRoundRect(ctx, pillX, pillY, pillW, pillH, 17);
      ctx.fillStyle = isDark ? 'rgba(82, 165, 255, 0.20)' : 'rgba(37, 132, 244, 0.11)';
      ctx.fill();

      ctx.fillStyle = isDark ? '#7cc0ff' : '#176fd8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pctLabel, pillX + pillW / 2, pillY + pillH / 2 + 1);
      ctx.textBaseline = 'alphabetic';

      y += rowH;
    });

    // Summary Verification Row
    y += 10;
    drawRoundRect(ctx, padX + 12, y - 4, W - padX * 2 - 24, 58, 18);
    ctx.fillStyle = isDark ? '#182a42' : '#f1f7ff';
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = textMuted;
    ctx.font = `700 25px ${fontStack}`;
    ctx.fillText(`Total · ${state.participants.length} people · 100%`, padX + 34, y + 33);

    ctx.textAlign = 'right';
    ctx.fillStyle = textMain;
    ctx.font = `800 29px ${fontStack}`;
    ctx.fillText(formatMoney(state.total), W - padX - 34, y + 34);

    // Dashed Divider
    y += 82;
    ctx.save();
    ctx.setLineDash([10, 12]);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(padX + 18, y);
    ctx.lineTo(W - padX - 18, y);
    ctx.stroke();
    ctx.restore();

    // QR Code Section (Cropped QR ONLY on sleek white scan box)
    y += 42;
    ctx.textAlign = 'center';
    ctx.fillStyle = textMuted;
    ctx.font = `700 24px ${fontStack}`;
    ctx.fillText('SCAN QR TO PAY', W / 2, y + 16);

    const qrX = (W - qrBoxSize) / 2;
    const qrY = y + 40;

    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0,0,0,0.35)' : 'rgba(24, 78, 152, 0.09)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    drawRoundRect(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 30);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    drawRoundRect(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 30);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = isDark ? '#2c4669' : '#d6e7fb';
    ctx.stroke();

    if (qrImageObj) {
      const innerPad = 20;
      ctx.drawImage(qrImageObj, qrX + innerPad, qrY + innerPad, qrBoxSize - innerPad * 2, qrBoxSize - innerPad * 2);
    }

    // Receiver label below QR
    const labelY = qrY + qrBoxSize + 52;
    if (state.receiverName && state.receiverName.trim()) {
      ctx.fillStyle = textMain;
      ctx.font = `800 32px ${fontStack}`;
      ctx.fillText(state.receiverName.trim(), W / 2, labelY);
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
        const dLabel = discountLabel(p);
        const tag = dLabel ? ` · ${dLabel}` : '';
        return `${mark} ${p.name}: ${formatMoney(p.amount)} (${pctMap[p.id] || '0'}%${tag})`;
      })
    ];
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
          <strong>No saved meals yet</strong>
          Tap "Save to history" on the Split tab to remember friend groups and bills.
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
                <p class="item-sub">${d} · ${h.participants.length} people${locPart}</p>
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
              <button type="button" class="btn btn-primary btn-sm" data-h-action="load">Load group</button>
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
    if (tab === 'share') renderShareCanvas();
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
  });

  el.btnCountPlus.addEventListener('click', () => {
    setParticipantCount(state.participants.length + 1);
    renderParticipants();
  });

  el.countInput.addEventListener('change', (e) => {
    setParticipantCount(parseInt(e.target.value, 10));
    renderParticipants();
  });

  el.btnResetEqual.addEventListener('click', () => {
    resetEqualSplit();
    renderParticipants();
    showToast('Split equally across everyone');
  });

  el.btnUnlockAll.addEventListener('click', () => {
    state.participants.forEach((p) => {
      p.pinned = false;
      p.discountType = null;
      p.discountValue = 0;
    });
    openDiscountId = null;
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

    if (act === 'pin') {
      p.pinned = !p.pinned;
      if (!p.pinned) {
        p.discountType = null;
        p.discountValue = 0;
      }
      saveState();
      renderParticipants();
    } else if (act === 'paid') {
      p.paid = !p.paid;
      saveState();
      renderParticipants();
    } else if (act === 'toggle-discount') {
      openDiscountId = openDiscountId === p.id ? null : p.id;
      renderParticipants();
    } else if (act === 'clear-discount') {
      applyDiscount(p.id, null, 0);
      openDiscountId = null;
      renderParticipants();
      showToast(`Removed discount for ${p.name}`);
    } else if (act === 'quick-discount') {
      const pct = parseFloat(actionEl.dataset.pct) || 0;
      applyDiscount(p.id, 'pct', pct);
      openDiscountId = null;
      renderParticipants();
      showToast(`Applied ${pct >= 100 ? 'Free' : pct + '% off'} to ${p.name}`);
    } else if (act === 'apply-custom-discount') {
      const valEl = card.querySelector('[data-role="disc-val"]');
      const typeEl = card.querySelector('[data-role="disc-type"]');
      const val = parseFloat(valEl?.value) || 0;
      const type = typeEl?.value || 'pct';
      applyDiscount(p.id, val > 0 ? type : null, val);
      openDiscountId = null;
      renderParticipants();
      if (val > 0) showToast(`Discount applied to ${p.name}`);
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
      if (avatar) avatar.textContent = (p.name.trim()[0] || '?').toUpperCase();
      saveState();
    } else if (field === 'slider') {
      const val = parseFloat(e.target.value) || 0;
      p.discountType = null;
      p.discountValue = 0;
      adjustParticipantAmount(p.id, val, true);
      syncAllParticipantCards(p.id, 'slider');
    } else if (field === 'amount') {
      const val = parseNumeric(e.target.value);
      p.discountType = null;
      p.discountValue = 0;
      adjustParticipantAmount(p.id, val, true);
      syncAllParticipantCards(p.id, 'amount');
    } else if (field === 'pct') {
      const pctVal = Math.max(0, Math.min(100, parseNumeric(e.target.value)));
      const newAmt = (state.total * pctVal) / 100;
      p.discountType = null;
      p.discountValue = 0;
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
