// ==========================================
// 1. FIREBASE INITIALIZATION
// ==========================================
const firebaseConfig = {
  apiKey: "AIzaSyB2-e5VYWXTY3g5mtfIP8ivEDOvi8mZmys",
  authDomain: "home-maintenance-hub-2319d.firebaseapp.com",
  projectId: "home-maintenance-hub-2319d",
  storageBucket: "home-maintenance-hub-2319d.firebasestorage.app",
  messagingSenderId: "782506625761",
  appId: "1:782506625761:web:cc4979661e299f94e3c5a0"
};

if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

const db = firebase.firestore();
const auth = firebase.auth();

// Application State
let activeTasks = [];
let inventoryItems = [];
let maintenanceLogs = [];
let selectedTask = null;
let html5QrCode = null;
let currentTaskFilter = 'ALL';
let currentHistoryFilter = 'ALL';

// Calendar & Inline Part Creation State
let calendarViewYear = new Date().getFullYear();
let calendarViewMonth = new Date().getMonth();
let calendarSelectedDate = '';
let previousLinkedInventoryId = '';
let isCreatingPartFromTaskDrawer = false;
let pendingLinkedInventoryId = null;

// Firestore listener unsubscribe handles
let unsubTasks = null;
let unsubInventory = null;
let unsubLogs = null;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js'));
}

// ==========================================
// DATE & FORMATTING HELPERS (NO FRI/SAT RULE)
// ==========================================
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toDateStr(input) {
  if (!input) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  if (typeof input === 'string') {
    const match = input.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
    const parsed = new Date(input);
    if (!isNaN(parsed)) {
      return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
    }
  }
  if (input instanceof Date && !isNaN(input)) {
    return `${input.getFullYear()}-${String(input.getMonth() + 1).padStart(2, '0')}-${String(input.getDate()).padStart(2, '0')}`;
  }
  return toDateStr(null);
}

function parseLocalDate(dateInput) {
  const [y, m, d] = toDateStr(dateInput).split('-').map(Number);
  return new Date(y, m - 1, d);
}

// Ensure no task lands on Friday (5) or Saturday (6); push both to the Sunday after
function avoidFriSat(dateInput) {
  const d = parseLocalDate(dateInput);
  const day = d.getDay();
  if (day === 5) {
    d.setDate(d.getDate() + 2);
  } else if (day === 6) {
    d.setDate(d.getDate() + 1);
  }
  return toDateStr(d);
}

function addDaysAvoidingFriSat(baseDateInput, days) {
  const d = parseLocalDate(baseDateInput);
  d.setDate(d.getDate() + days);
  return avoidFriSat(d);
}

function dateStrToFirestoreISO(dateInput) {
  return `${avoidFriSat(dateInput)}T00:00:00.000Z`;
}

function diffCalendarDays(targetDateInput) {
  const now = new Date();
  const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetLocal = parseLocalDate(avoidFriSat(targetDateInput));
  return Math.round((targetLocal - todayLocal) / (1000 * 60 * 60 * 24));
}

calendarSelectedDate = toDateStr(new Date());

// ==========================================
// 2. GOOGLE AUTHENTICATION & ACCESS CONTROL
// ==========================================
function setConnectionBadge(status) {
  const badge = document.getElementById('connectionStatus');
  if (!badge) return;

  if (status === 'live') {
    badge.className = 'flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-semibold';
    badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Live Sync';
  } else if (status === 'denied') {
    badge.className = 'flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-500/10 text-rose-400 text-xs font-semibold';
    badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-rose-400"></span> Access Denied';
  } else {
    badge.className = 'flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800 text-slate-400 text-xs font-semibold';
    badge.innerHTML = '<span class="w-2 h-2 rounded-full bg-slate-500"></span> Locked';
  }
}

function showAuthOverlay(subtitleText, errorText = null, showSwitchBtn = false) {
  const overlay = document.getElementById('authOverlay');
  const subtitle = document.getElementById('authSubtitle');
  const actions = document.getElementById('authActions');
  const errorBox = document.getElementById('authError');
  const signInBtn = document.getElementById('btnGoogleSignIn');
  const switchBtn = document.getElementById('btnAuthSwitch');

  if (!overlay) return;
  overlay.classList.remove('hidden');
  if (subtitle) subtitle.innerText = subtitleText;
  if (actions) actions.classList.remove('hidden');

  if (errorText && errorBox) {
    errorBox.innerText = errorText;
    errorBox.classList.remove('hidden');
  } else if (errorBox) {
    errorBox.classList.add('hidden');
  }

  if (showSwitchBtn) {
    signInBtn?.classList.add('hidden');
    switchBtn?.classList.remove('hidden');
  } else {
    signInBtn?.classList.remove('hidden');
    switchBtn?.classList.add('hidden');
  }
}

function hideAuthOverlay() {
  document.getElementById('authOverlay')?.classList.add('hidden');
}

window.signInWithGoogle = async function() {
  const errorBox = document.getElementById('authError');
  errorBox?.classList.add('hidden');

  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    await auth.signInWithPopup(provider);
  } catch (err) {
    if (err.code === 'auth/popup-closed-by-user') return;
    showAuthOverlay('Sign in with an authorized household Google account', 'Sign-in failed: ' + err.message, false);
  }
};

window.signOutUser = async function() {
  await auth.signOut();
};

// ==========================================
// 3. REAL-TIME DATA LISTENERS (AUTH-GATED)
// ==========================================
function stopListeners() {
  if (unsubTasks) { unsubTasks(); unsubTasks = null; }
  if (unsubInventory) { unsubInventory(); unsubInventory = null; }
  if (unsubLogs) { unsubLogs(); unsubLogs = null; }

  activeTasks = [];
  inventoryItems = [];
  maintenanceLogs = [];
  renderTasks();
  renderCalendar();
  renderInventory();
  renderHistory();
}

function handleFirestoreError(err) {
  console.error('Firestore listener error:', err);
  if (err.code === 'permission-denied') {
    const email = auth.currentUser?.email || 'this account';
    stopListeners();
    setConnectionBadge('denied');
    showAuthOverlay(
      'Private household access only',
      `Access denied for ${email}. Sign in with an authorized account or check your Firestore security rules.`,
      true
    );
  }
}

function startListeners() {
  stopListeners();

  unsubTasks = db.collection('maintenance_tasks').onSnapshot((snapshot) => {
    activeTasks = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    setConnectionBadge('live');
    renderTasks();
    renderCalendar();
    updateLinkedInventoryDropdown();
  }, handleFirestoreError);

  unsubInventory = db.collection('inventory_items').onSnapshot((snapshot) => {
    inventoryItems = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    renderInventory();
    renderTasks();
    renderCalendar();
    updateLinkedInventoryDropdown();
  }, handleFirestoreError);

  unsubLogs = db.collection('task_logs').onSnapshot((snapshot) => {
    maintenanceLogs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    renderHistory();
    renderTasks();
    renderCalendar();
  }, handleFirestoreError);
}

auth.onAuthStateChanged((user) => {
  const emailSpan = document.getElementById('signedInEmail');
  if (user) {
    if (emailSpan) emailSpan.innerText = user.email || 'Authorized User';
    hideAuthOverlay();
    startListeners();
  } else {
    if (emailSpan) emailSpan.innerText = '—';
    stopListeners();
    setConnectionBadge('locked');
    showAuthOverlay('Sign in with an authorized household Google account', null, false);
  }
});

// 4. UI RENDERING: MAINTENANCE CYCLES (WITH FILTER CHIPS)
function renderTasks() {
  const container = document.getElementById('taskList');
  const countBadge = document.getElementById('taskCountBadge');
  const filterBox = document.getElementById('taskFilterContainer');
  if (!container) return;

  if (filterBox) {
    const assets = ['ALL', ...new Set(activeTasks.map(t => t.assetName).filter(Boolean))];
    filterBox.innerHTML = assets.map(asset => `
      <button onclick="filterTasks('${asset}')" 
        class="task-chip px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition ${currentTaskFilter === asset ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-400 hover:text-white'}">
        ${asset === 'ALL' ? 'All Systems' : asset}
      </button>
    `).join('');
  }

  const filtered = currentTaskFilter === 'ALL' 
    ? activeTasks 
    : activeTasks.filter(t => t.assetName === currentTaskFilter);

  if (activeTasks.length === 0) {
    container.innerHTML = `
      <div class="text-center py-10 bg-slate-800/40 rounded-2xl border border-slate-800 p-6">
        <p class="text-slate-400 text-sm">No maintenance tasks configured.</p>
        <button onclick="openTaskDrawer()" class="mt-3 px-4 py-2 bg-sky-600 rounded-xl text-xs font-bold text-white">
          + Add First Task
        </button>
      </div>`;
    if (countBadge) countBadge.innerText = '0 Active';
    lucide.createIcons();
    return;
  }

  if (countBadge) countBadge.innerText = `${activeTasks.length} Active`;
  const sorted = [...filtered].sort((a, b) => avoidFriSat(a.nextDueDate).localeCompare(avoidFriSat(b.nextDueDate)));

  container.innerHTML = sorted.map(task => {
    const diffDays = diffCalendarDays(task.nextDueDate);
    
    let badge = `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">In ${diffDays}d</span>`;
    if (diffDays <= 0) {
      badge = `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-500/20 text-rose-400 border border-rose-500/30 animate-pulse">DUE NOW</span>`;
    } else if (diffDays <= 14) {
      badge = `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">In ${diffDays}d</span>`;
    }

    const linkedItem = inventoryItems.find(i => i.id === task.linkedInventoryId);
    let inventoryNotice = '';
    if (linkedItem) {
      const stockOk = linkedItem.qtyOnHand >= (task.qtyRequired || 1);
      inventoryNotice = `
        <div class="mt-2 pt-2 border-t border-slate-700/60 flex items-center justify-between text-xs">
          <span class="text-slate-400 truncate">Part: ${linkedItem.name}</span>
          <span class="font-bold shrink-0 ml-2 ${stockOk ? 'text-emerald-400' : 'text-rose-400'}">
            ${linkedItem.qtyOnHand} in stock (${linkedItem.location})
          </span>
        </div>`;
    }

    const recentLog = maintenanceLogs
      .filter(l => l.taskId === task.id || l.taskTitle === task.title)
      .sort((a, b) => new Date(b.completedDate) - new Date(a.completedDate))[0];

    const lastDoneText = recentLog 
      ? `Last: ${new Date(recentLog.completedDate).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}` 
      : 'No prior logs recorded';

    return `
      <div class="bg-slate-800/80 border border-slate-700 rounded-2xl p-4 shadow-sm hover:border-slate-600 transition">
        <div class="flex items-start justify-between gap-2">
          <div class="flex-1">
            <span class="text-[10px] font-bold text-sky-400 uppercase tracking-wide">${task.assetName || 'General'}</span>
            <h3 class="font-bold text-white text-sm leading-snug">${task.title}</h3>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            ${badge}
            <button onclick="openTaskDrawer('${task.id}')" class="p-1.5 text-slate-400 hover:text-white rounded-lg bg-slate-700/50">
              <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>

        <p class="text-xs text-slate-400 mt-1">${task.memo || ''}</p>
        ${inventoryNotice}

        <div class="mt-3 pt-2.5 border-t border-slate-700/40 flex items-center justify-between text-xs">
          <span class="text-[11px] text-slate-500">${lastDoneText} (Every ${task.intervalDays}d)</span>
          <button onclick="openCompleteModal('${task.id}')" 
            class="px-3.5 py-1.5 bg-sky-600 hover:bg-sky-500 active:scale-95 rounded-lg text-white font-bold text-xs flex items-center gap-1.5 transition">
            <i data-lucide="check" class="w-3.5 h-3.5"></i> Log Service
          </button>
        </div>
      </div>
    `;
  }).join('');

  lucide.createIcons();
}

window.filterTasks = function(asset) {
  currentTaskFilter = asset;
  renderTasks();
};

// 4B. UI RENDERING: MAINTENANCE CALENDAR
function getCalendarMonthEvents(year, month) {
  const monthStart = new Date(year, month, 1);
  const monthEnd = new Date(year, month + 1, 0);
  const startStr = toDateStr(monthStart);
  const endStr = toDateStr(monthEnd);

  const eventsByDate = {};
  const addEvent = (dateStr, ev) => {
    if (!eventsByDate[dateStr]) eventsByDate[dateStr] = [];
    eventsByDate[dateStr].push(ev);
  };

  activeTasks.forEach(task => {
    const dueStr = avoidFriSat(task.nextDueDate);
    if (dueStr >= startStr && dueStr <= endStr) {
      addEvent(dueStr, { type: 'due', dateStr: dueStr, task });
    }

    const interval = Math.max(1, parseInt(task.intervalDays, 10) || 30);
    let cursor = dueStr;
    let guard = 0;
    while (cursor < endStr && guard < 400) {
      const next = addDaysAvoidingFriSat(cursor, interval);
      if (next <= cursor) break;
      cursor = next;
      if (cursor >= startStr && cursor <= endStr) {
        addEvent(cursor, { type: 'projected', dateStr: cursor, task });
      }
      guard++;
    }
  });

  maintenanceLogs.forEach(log => {
    if (!log.completedDate) return;
    const logStr = toDateStr(log.completedDate);
    if (logStr >= startStr && logStr <= endStr) {
      addEvent(logStr, { type: 'logged', dateStr: logStr, log });
    }
  });

  return eventsByDate;
}

function renderCalendar() {
  const grid = document.getElementById('calendarGrid');
  const label = document.getElementById('calendarMonthLabel');
  const dayDetails = document.getElementById('calendarDayDetails');
  const monthList = document.getElementById('calendarMonthList');
  if (!grid || !label) return;

  const todayStr = toDateStr(new Date());
  const firstOfMonth = new Date(calendarViewYear, calendarViewMonth, 1);
  const daysInMonth = new Date(calendarViewYear, calendarViewMonth + 1, 0).getDate();
  const startWeekday = firstOfMonth.getDay();

  label.innerText = firstOfMonth.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });

  const eventsByDate = getCalendarMonthEvents(calendarViewYear, calendarViewMonth);

  // Build grid cells
  let cellsHtml = '';
  for (let i = 0; i < startWeekday; i++) {
    cellsHtml += `<div class="h-11 rounded-xl"></div>`;
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const cellDate = new Date(calendarViewYear, calendarViewMonth, day);
    const dateStr = toDateStr(cellDate);
    const weekday = cellDate.getDay();
    const isFriSat = weekday === 5 || weekday === 6;
    const isToday = dateStr === todayStr;
    const isSelected = dateStr === calendarSelectedDate;
    const dayEvents = eventsByDate[dateStr] || [];

    const hasOverdue = dayEvents.some(e => e.type === 'due' && diffCalendarDays(e.dateStr) <= 0);
    const hasSoon = dayEvents.some(e => e.type === 'due' && diffCalendarDays(e.dateStr) > 0 && diffCalendarDays(e.dateStr) <= 14);
    const hasScheduled = dayEvents.some(e => e.type === 'due' && diffCalendarDays(e.dateStr) > 14);
    const hasProjected = dayEvents.some(e => e.type === 'projected');
    const hasLogged = dayEvents.some(e => e.type === 'logged');

    let dotsHtml = '';
    if (hasOverdue) dotsHtml += `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span>`;
    if (hasSoon) dotsHtml += `<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span>`;
    if (hasScheduled) dotsHtml += `<span class="w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-sky-400'}"></span>`;
    if (hasProjected && !hasScheduled && !hasSoon && !hasOverdue) {
      dotsHtml += `<span class="w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-sky-200' : 'bg-sky-400/50 ring-1 ring-sky-400/70'}"></span>`;
    } else if (hasProjected) {
      dotsHtml += `<span class="w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-sky-200' : 'bg-sky-400/50'}"></span>`;
    }
    if (hasLogged) dotsHtml += `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>`;

    let cellClasses = 'h-11 rounded-xl flex flex-col items-center justify-center gap-0.5 text-xs transition active:scale-95 ';
    if (isSelected) {
      cellClasses += 'bg-sky-600 text-white font-bold shadow-sm';
    } else if (isFriSat) {
      cellClasses += 'bg-slate-900/35 text-slate-600 hover:bg-slate-800/70';
    } else {
      cellClasses += 'bg-slate-900/70 text-slate-200 hover:bg-slate-700/70 font-medium';
    }
    if (isToday && !isSelected) {
      cellClasses += ' ring-1 ring-sky-500 text-sky-300 font-bold';
    }

    cellsHtml += `
      <button type="button" onclick="selectCalendarDate('${dateStr}')" class="${cellClasses}">
        <span class="leading-none">${day}</span>
        <span class="flex items-center justify-center gap-0.5 h-1.5">${dotsHtml}</span>
      </button>
    `;
  }

  grid.innerHTML = cellsHtml;

  // Render Selected Day Details
  if (dayDetails) {
    const selDateObj = parseLocalDate(calendarSelectedDate);
    const selLabel = selDateObj.toLocaleDateString('en-CA', {
      weekday: 'long', month: 'short', day: 'numeric', year: 'numeric'
    });
    const selEvents = eventsByDate[calendarSelectedDate] || [];
    const selDay = selDateObj.getDay();
    const isSelFriSat = selDay === 5 || selDay === 6;

    const eventCardsHtml = selEvents.length > 0 ? selEvents.map(ev => {
      if (ev.type === 'due' || ev.type === 'projected') {
        const task = ev.task;
        const isProjected = ev.type === 'projected';
        const diffDays = diffCalendarDays(ev.dateStr);
        let badge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-500/20 text-sky-300 border border-sky-500/30">Scheduled</span>`;
        if (isProjected) {
          badge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-700/80 text-sky-300 border border-sky-500/30">Projected</span>`;
        } else if (diffDays <= 0) {
          badge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-400 border border-rose-500/30">DUE NOW</span>`;
        } else if (diffDays <= 14) {
          badge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">In ${diffDays}d</span>`;
        }

        const linkedItem = inventoryItems.find(i => i.id === task.linkedInventoryId);
        const partLine = linkedItem
          ? `<p class="text-[11px] text-slate-400 mt-1">Part: ${escapeHtml(linkedItem.name)} (${linkedItem.qtyOnHand} on hand)</p>`
          : '';

        return `
          <div class="bg-slate-800/80 border ${isProjected ? 'border-slate-700/60 border-dashed' : 'border-slate-700'} rounded-2xl p-3.5 space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <span class="text-[10px] font-bold text-sky-400 uppercase tracking-wide">${escapeHtml(task.assetName || 'General')}</span>
                <h4 class="font-bold text-white text-sm leading-snug">${escapeHtml(task.title)}</h4>
                ${partLine}
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                ${badge}
                <button onclick="openTaskDrawer('${task.id}')" class="p-1.5 text-slate-400 hover:text-white rounded-lg bg-slate-700/50" aria-label="Edit task">
                  <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>
            <div class="flex items-center justify-between pt-2 border-t border-slate-700/40 text-xs">
              <span class="text-[11px] text-slate-500">Every ${task.intervalDays || 30}d</span>
              ${isProjected
                ? `<span class="text-[11px] text-slate-500">Future cycle repeat</span>`
                : `<button onclick="openCompleteModal('${task.id}')" class="px-3 py-1 bg-sky-600 hover:bg-sky-500 active:scale-95 rounded-lg text-white font-bold text-xs flex items-center gap-1 transition">
                    <i data-lucide="check" class="w-3.5 h-3.5"></i> Log Service
                  </button>`
              }
            </div>
          </div>
        `;
      }

      const log = ev.log;
      return `
        <div class="bg-slate-800/60 border border-emerald-500/30 rounded-2xl p-3.5 space-y-1">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <span class="text-[10px] font-bold text-emerald-400 uppercase tracking-wide">${escapeHtml(log.assetName || 'Equipment')}</span>
              <h4 class="font-bold text-white text-sm leading-snug">${escapeHtml(log.taskTitle)}</h4>
            </div>
            <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 shrink-0">Logged</span>
          </div>
          ${log.notes ? `<p class="text-xs text-slate-400">${escapeHtml(log.notes)}</p>` : ''}
        </div>
      `;
    }).join('') : `
      <div class="bg-slate-800/40 border border-slate-800 rounded-2xl p-4 text-center">
        <p class="text-xs text-slate-400">
          ${isSelFriSat
            ? 'Fridays & Saturdays stay clear — any tasks landing here automatically shift to Sunday.'
            : 'No maintenance tasks scheduled for this date.'}
        </p>
      </div>
    `;

    dayDetails.innerHTML = `
      <div class="flex items-center justify-between">
        <h3 class="text-xs font-bold uppercase tracking-wider text-slate-400">${escapeHtml(selLabel)}</h3>
        <button onclick="openTaskDrawer(null, '${calendarSelectedDate}')" class="px-2.5 py-1 bg-sky-600 hover:bg-sky-500 active:scale-95 text-white text-[11px] font-bold rounded-lg flex items-center gap-1 transition">
          <i data-lucide="plus" class="w-3.5 h-3.5"></i> Add Task
        </button>
      </div>
      ${eventCardsHtml}
    `;
  }

  // Render Month Schedule Summary
  if (monthList) {
    const scheduledEvents = Object.keys(eventsByDate)
      .sort()
      .flatMap(dateStr => eventsByDate[dateStr].filter(e => e.type === 'due' || e.type === 'projected'));

    if (scheduledEvents.length === 0) {
      monthList.innerHTML = `
        <div class="pt-1">
          <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">This Month's Schedule</h3>
          <p class="text-xs text-slate-500 bg-slate-800/30 border border-slate-800 rounded-xl p-3 text-center">No tasks scheduled in this month.</p>
        </div>
      `;
    } else {
      monthList.innerHTML = `
        <div class="pt-1 space-y-2">
          <h3 class="text-xs font-bold uppercase tracking-wider text-slate-500">This Month's Schedule (${scheduledEvents.length})</h3>
          <div class="space-y-1.5">
            ${scheduledEvents.map(ev => {
              const dObj = parseLocalDate(ev.dateStr);
              const shortDate = dObj.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
              const isProj = ev.type === 'projected';
              return `
                <button type="button" onclick="selectCalendarDate('${ev.dateStr}')"
                  class="w-full text-left bg-slate-800/60 hover:bg-slate-800 border border-slate-700/70 rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 transition">
                  <div class="min-w-0 flex-1">
                    <p class="text-xs font-bold text-white truncate">${escapeHtml(ev.task.title)}</p>
                    <p class="text-[11px] text-slate-400 truncate">${escapeHtml(ev.task.assetName || 'General')}</p>
                  </div>
                  <div class="text-right shrink-0">
                    <span class="text-[11px] font-semibold ${isProj ? 'text-slate-400' : 'text-sky-400'}">${escapeHtml(shortDate)}</span>
                    ${isProj ? `<span class="block text-[9px] text-slate-500 uppercase">Projected</span>` : ''}
                  </div>
                </button>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }
  }

  lucide.createIcons();
}

window.calendarChangeMonth = function(delta) {
  const next = new Date(calendarViewYear, calendarViewMonth + delta, 1);
  calendarViewYear = next.getFullYear();
  calendarViewMonth = next.getMonth();

  // Keep selected date within the newly displayed month (pick first scheduled day, or 1st)
  const eventsByDate = getCalendarMonthEvents(calendarViewYear, calendarViewMonth);
  const datesWithEvents = Object.keys(eventsByDate).sort();
  const todayStr = toDateStr(new Date());
  if (todayStr.startsWith(`${calendarViewYear}-${String(calendarViewMonth + 1).padStart(2, '0')}`)) {
    calendarSelectedDate = todayStr;
  } else if (datesWithEvents.length > 0) {
    calendarSelectedDate = datesWithEvents[0];
  } else {
    calendarSelectedDate = toDateStr(next);
  }
  renderCalendar();
};

window.calendarGoToday = function() {
  const now = new Date();
  calendarViewYear = now.getFullYear();
  calendarViewMonth = now.getMonth();
  calendarSelectedDate = toDateStr(now);
  renderCalendar();
};

window.selectCalendarDate = function(dateStr) {
  calendarSelectedDate = toDateStr(dateStr);
  const d = parseLocalDate(calendarSelectedDate);
  calendarViewYear = d.getFullYear();
  calendarViewMonth = d.getMonth();
  renderCalendar();
};

// 5. UI RENDERING: SERVICE PROOF LEDGER (VAULT)
function renderHistory() {
  const container = document.getElementById('historyList');
  const countBadge = document.getElementById('logCountBadge');
  const filterBox = document.getElementById('historyFilterContainer');
  if (!container) return;

  if (countBadge) countBadge.innerText = `${maintenanceLogs.length} Records`;

  if (filterBox) {
    const assets = ['ALL', ...new Set(maintenanceLogs.map(l => l.assetName).filter(Boolean))];
    filterBox.innerHTML = assets.map(asset => `
      <button onclick="filterHistory('${asset}')" 
        class="history-chip px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition ${currentHistoryFilter === asset ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-400 hover:text-white'}">
        ${asset === 'ALL' ? 'All Systems' : asset}
      </button>
    `).join('');
  }

  const filtered = currentHistoryFilter === 'ALL' 
    ? maintenanceLogs 
    : maintenanceLogs.filter(l => l.assetName === currentHistoryFilter);

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="text-center py-10 bg-slate-800/40 rounded-2xl border border-slate-800 p-6">
        <p class="text-slate-400 text-sm">No service entries recorded.</p>
        <p class="text-xs text-slate-500 mt-1">Tap "Log Service" on any maintenance cycle to create proof.</p>
      </div>`;
    return;
  }

  const sorted = [...filtered].sort((a, b) => new Date(b.completedDate) - new Date(a.completedDate));

  container.innerHTML = sorted.map(log => {
    const d = new Date(log.completedDate);
    const dateFormatted = d.toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' });
    const timeFormatted = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    let photoHtml = '';
    if (log.photoBase64) {
      photoHtml = `
        <div class="mt-2">
          <img src="${log.photoBase64}" onclick="openPhotoLightbox('${log.photoBase64}')" 
            class="w-20 h-20 object-cover rounded-xl border border-slate-700 cursor-pointer active:scale-95 transition" 
            alt="Service Evidence Photo" />
          <span class="text-[10px] text-slate-500 block mt-0.5">Proof Photo (Tap to view)</span>
        </div>`;
    }

    return `
      <div class="bg-slate-800/80 border border-slate-700 rounded-2xl p-4 shadow-sm space-y-2">
        <div class="flex items-start justify-between gap-2">
          <div>
            <span class="text-[10px] font-bold text-sky-400 uppercase tracking-wide">${log.assetName || 'Equipment'}</span>
            <h3 class="font-bold text-white text-sm leading-snug">${log.taskTitle}</h3>
          </div>
          <div class="text-right">
            <span class="text-xs font-bold text-emerald-400">${dateFormatted}</span>
            <span class="text-[10px] text-slate-500 block">${timeFormatted}</span>
          </div>
        </div>

        ${log.consumedPartName ? `
          <div class="text-[11px] text-slate-300 flex items-center gap-1.5">
            <span class="text-slate-500">Replaced:</span> <b>${log.consumedPartName}</b>
          </div>` : ''}

        ${log.notes ? `
          <div class="bg-slate-900/60 p-2.5 rounded-xl text-xs text-slate-300 border border-slate-800">
            <span class="text-slate-500 text-[10px] uppercase font-bold block mb-0.5">Readings / Service Notes</span>
            ${log.notes}
          </div>` : ''}

        ${photoHtml}

        <div class="pt-1 flex justify-end">
          <button onclick="deleteLogEntry('${log.id}')" class="text-slate-500 hover:text-rose-400 text-[11px] p-1 flex items-center gap-1 transition">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i> Delete Record
          </button>
        </div>
      </div>
    `;
  }).join('');

  lucide.createIcons();
}

window.filterHistory = function(asset) {
  currentHistoryFilter = asset;
  renderHistory();
};

window.deleteLogEntry = async function(id) {
  if (!confirm('Permanently delete this service proof record?')) return;
  await db.collection('task_logs').doc(id).delete();
};

// 6. PRINTABLE SERVICE BINDER EXPORT
window.exportProofBinder = function() {
  if (maintenanceLogs.length === 0) {
    alert('No maintenance history logged yet to export.');
    return;
  }

  const sorted = [...maintenanceLogs].sort((a, b) => new Date(b.completedDate) - new Date(a.completedDate));
  const printWindow = window.open('', '_blank');
  const rows = sorted.map(log => `
    <tr style="border-bottom: 1px solid #ddd;">
      <td style="padding: 8px; font-size: 12px;">${new Date(log.completedDate).toLocaleDateString('en-CA')}</td>
      <td style="padding: 8px; font-size: 12px; font-weight: bold;">${log.assetName || ''}</td>
      <td style="padding: 8px; font-size: 12px;">${log.taskTitle}</td>
      <td style="padding: 8px; font-size: 12px;">${log.consumedPartName || '—'}</td>
      <td style="padding: 8px; font-size: 12px;">${log.notes || 'Routine service completed'}</td>
    </tr>
  `).join('');

  printWindow.document.write(`
    <html>
      <head>
        <title>Home Equipment Maintenance Ledger</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 25px; color: #111; }
          h1 { margin-bottom: 4px; font-size: 20px; }
          p { color: #666; font-size: 12px; margin-top: 0; }
          table { width: 100%; border-collapse: collapse; margin-top: 20px; text-align: left; }
          th { background: #f4f4f4; padding: 8px; font-size: 12px; border-bottom: 2px solid #ccc; }
        </style>
      </head>
      <body>
        <h1>Property Maintenance & Service Ledger</h1>
        <p>Generated: ${new Date().toLocaleDateString('en-CA')} | Official preventative care and proof record</p>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>System</th>
              <th>Task Action</th>
              <th>Replaced Part</th>
              <th>Notes / Readings</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </body>
    </html>
  `);
  printWindow.document.close();
  printWindow.focus();
  setTimeout(() => printWindow.print(), 500);
};

// 7. UI RENDERING: INVENTORY (SPARES)
function renderInventory() {
  const container = document.getElementById('inventoryList');
  const alertBadge = document.getElementById('reorderAlertBadge');
  const query = (document.getElementById('inventorySearchInput')?.value || '').toLowerCase();
  if (!container) return;

  const filtered = inventoryItems.filter(item => 
    item.name.toLowerCase().includes(query) ||
    item.location.toLowerCase().includes(query) ||
    (item.sku && item.sku.toLowerCase().includes(query))
  );

  const needsReorderCount = inventoryItems.filter(i => i.qtyOnHand <= i.qtyMinPar).length;
  if (needsReorderCount > 0 && alertBadge) {
    alertBadge.innerText = `${needsReorderCount} Needs Reorder`;
    alertBadge.classList.remove('hidden');
  } else if (alertBadge) {
    alertBadge.classList.add('hidden');
  }

  container.innerHTML = filtered.map(item => {
    const isLow = item.qtyOnHand <= item.qtyMinPar;
    return `
      <div class="bg-slate-800/80 border ${isLow ? 'border-amber-500/40' : 'border-slate-700'} rounded-2xl p-4 space-y-2.5">
        <div class="flex justify-between items-start">
          <div>
            <h4 class="font-bold text-white text-sm">${item.name}</h4>
            <p class="text-xs text-slate-400">Fits: ${item.unitFit || 'General'}</p>
          </div>
          <div class="flex items-center gap-2">
            <div class="text-right">
              <span class="text-sm font-black ${item.qtyOnHand === 0 ? 'text-rose-400' : isLow ? 'text-amber-400' : 'text-emerald-400'}">
                ${item.qtyOnHand} on hand
              </span>
              <p class="text-[10px] text-slate-500">Min: ${item.qtyMinPar}</p>
            </div>
            <button onclick="openInventoryDrawer('${item.id}')" class="p-1.5 text-slate-400 hover:text-white rounded-lg bg-slate-700/50">
              <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>

        <div class="bg-slate-900/60 p-2.5 rounded-xl flex items-center justify-between text-xs text-slate-300">
          <span class="truncate">📍 ${item.location}</span>
          ${item.barcode ? `<span class="font-mono text-[10px] text-slate-500">${item.barcode}</span>` : ''}
        </div>

        <div class="flex items-center justify-between pt-1 text-xs">
          <span class="text-slate-400">~$${item.targetPriceCad || '0'} CAD (${item.vendor || 'Local'})</span>
          <div class="flex items-center gap-1.5">
            <button onclick="adjustInventory('${item.id}', -1)" class="w-8 h-8 bg-slate-700 hover:bg-slate-600 text-white rounded-lg flex items-center justify-center font-bold text-base active:scale-90">-</button>
            <button onclick="adjustInventory('${item.id}', 1)" class="w-8 h-8 bg-slate-700 hover:bg-slate-600 text-white rounded-lg flex items-center justify-center font-bold text-base active:scale-90">+</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  lucide.createIcons();
}

window.adjustInventory = async function(id, delta) {
  const item = inventoryItems.find(i => i.id === id);
  if (!item) return;
  const newQty = Math.max(0, (item.qtyOnHand || 0) + delta);
  await db.collection('inventory_items').doc(id).update({ qtyOnHand: newQty });
};

// 8. TASK DRAWER (ADD / EDIT / DUPLICATE)
function showTaskDueDateShiftHint(rawDateStr, adjustedDateStr) {
  const hint = document.getElementById('taskDueDateShiftHint');
  if (!hint) return;
  if (rawDateStr && adjustedDateStr && toDateStr(rawDateStr) !== adjustedDateStr) {
    const sunLabel = parseLocalDate(adjustedDateStr).toLocaleDateString('en-CA', {
      weekday: 'short', month: 'short', day: 'numeric'
    });
    hint.innerText = `Friday/Saturday tasks move to Sunday (${sunLabel}).`;
    hint.classList.remove('hidden');
  } else {
    hint.innerText = '';
    hint.classList.add('hidden');
  }
}

window.openTaskDrawer = function(taskId = null, presetDate = null) {
  const drawer = document.getElementById('taskDrawer');
  const title = document.getElementById('taskDrawerTitle');
  const deleteBtn = document.getElementById('btnDeleteTask');
  const cloneBtn = document.getElementById('btnCloneTask');

  pendingLinkedInventoryId = null;
  updateLinkedInventoryDropdown();

  if (taskId) {
    const task = activeTasks.find(t => t.id === taskId);
    if (!task) return;
    title.innerText = 'Edit Maintenance Task';
    document.getElementById('editTaskId').value = task.id;
    document.getElementById('taskAssetInput').value = task.assetName || '';
    document.getElementById('taskTitleInput').value = task.title || '';
    document.getElementById('taskIntervalInput').value = task.intervalDays || 30;
    const rawDue = toDateStr(task.nextDueDate);
    const adjustedDue = avoidFriSat(rawDue);
    document.getElementById('taskNextDueInput').value = adjustedDue;
    showTaskDueDateShiftHint(rawDue, adjustedDue);
    document.getElementById('taskLinkedInventorySelect').value = task.linkedInventoryId || '';
    previousLinkedInventoryId = task.linkedInventoryId || '';
    document.getElementById('taskMemoInput').value = task.memo || '';
    deleteBtn.classList.remove('hidden');
    cloneBtn.classList.remove('hidden');
  } else {
    title.innerText = 'New Maintenance Cycle';
    document.getElementById('editTaskId').value = '';
    document.getElementById('taskAssetInput').value = '';
    document.getElementById('taskTitleInput').value = '';
    document.getElementById('taskIntervalInput').value = '30';

    let rawDue;
    if (presetDate) {
      rawDue = toDateStr(presetDate);
    } else {
      const d = new Date();
      d.setDate(d.getDate() + 30);
      rawDue = toDateStr(d);
    }
    const adjustedDue = avoidFriSat(rawDue);
    document.getElementById('taskNextDueInput').value = adjustedDue;
    showTaskDueDateShiftHint(rawDue, adjustedDue);
    document.getElementById('taskLinkedInventorySelect').value = '';
    previousLinkedInventoryId = '';
    document.getElementById('taskMemoInput').value = '';
    deleteBtn.classList.add('hidden');
    cloneBtn.classList.add('hidden');
  }

  drawer.classList.remove('hidden');
};

window.closeTaskDrawer = function() {
  document.getElementById('taskDrawer').classList.add('hidden');
  pendingLinkedInventoryId = null;
  showTaskDueDateShiftHint(null, null);
};

window.setTaskAsset = function(val) {
  document.getElementById('taskAssetInput').value = val;
};

window.setTaskInterval = function(days) {
  document.getElementById('taskIntervalInput').value = days;
  const d = new Date();
  d.setDate(d.getDate() + days);
  const rawDue = toDateStr(d);
  const adjustedDue = avoidFriSat(rawDue);
  document.getElementById('taskNextDueInput').value = adjustedDue;
  showTaskDueDateShiftHint(rawDue, adjustedDue);
};

window.cloneCurrentTask = function() {
  document.getElementById('editTaskId').value = '';
  document.getElementById('taskTitleInput').value += ' (Copy)';
  document.getElementById('taskDrawerTitle').innerText = 'Duplicate Task';
  document.getElementById('btnDeleteTask').classList.add('hidden');
  document.getElementById('btnCloneTask').classList.add('hidden');
};

window.saveTaskFromDrawer = async function() {
  const id = document.getElementById('editTaskId').value;
  const assetName = document.getElementById('taskAssetInput').value.trim();
  const title = document.getElementById('taskTitleInput').value.trim();
  const intervalDays = parseInt(document.getElementById('taskIntervalInput').value) || 30;
  const nextDueDateRaw = document.getElementById('taskNextDueInput').value;
  const linkedInventoryRaw = document.getElementById('taskLinkedInventorySelect').value;
  const linkedInventoryId = linkedInventoryRaw && linkedInventoryRaw !== '__CREATE_NEW__' ? linkedInventoryRaw : null;
  const memo = document.getElementById('taskMemoInput').value.trim();

  if (!assetName || !title) {
    alert('Please provide equipment name and task title.');
    return;
  }

  const payload = {
    assetName,
    title,
    intervalDays,
    nextDueDate: dateStrToFirestoreISO(nextDueDateRaw || toDateStr(new Date())),
    linkedInventoryId,
    qtyRequired: 1,
    memo
  };

  if (id) {
    await db.collection('maintenance_tasks').doc(id).update(payload);
  } else {
    payload.lastCompletedDate = new Date().toISOString();
    await db.collection('maintenance_tasks').add(payload);
  }

  closeTaskDrawer();
};

window.deleteCurrentTask = async function() {
  const id = document.getElementById('editTaskId').value;
  if (!id) return;
  if (!confirm('Are you sure you want to delete this maintenance cycle?')) return;
  await db.collection('maintenance_tasks').doc(id).delete();
  closeTaskDrawer();
};

function updateLinkedInventoryDropdown() {
  const select = document.getElementById('taskLinkedInventorySelect');
  if (!select) return;
  const targetVal = pendingLinkedInventoryId || (select.value !== '__CREATE_NEW__' ? select.value : previousLinkedInventoryId);

  select.innerHTML =
    '<option value="">No part required</option>' +
    '<option value="__CREATE_NEW__">+ Create new spare part...</option>' +
    inventoryItems.map(i => `<option value="${i.id}">${escapeHtml(i.name)} (${i.qtyOnHand} on hand)</option>`).join('');

  if (targetVal && inventoryItems.some(i => i.id === targetVal)) {
    select.value = targetVal;
    previousLinkedInventoryId = targetVal;
    if (pendingLinkedInventoryId === targetVal) {
      pendingLinkedInventoryId = null;
    }
  } else if (!pendingLinkedInventoryId) {
    select.value = '';
  }
}

document.getElementById('taskNextDueInput')?.addEventListener('change', (e) => {
  const raw = e.target.value;
  if (!raw) {
    showTaskDueDateShiftHint(null, null);
    return;
  }
  const adjusted = avoidFriSat(raw);
  if (adjusted !== raw) {
    e.target.value = adjusted;
  }
  showTaskDueDateShiftHint(raw, adjusted);
});

document.getElementById('taskLinkedInventorySelect')?.addEventListener('change', (e) => {
  const val = e.target.value;
  if (val === '__CREATE_NEW__') {
    e.target.value = previousLinkedInventoryId || '';
    const prefillFit = document.getElementById('taskAssetInput')?.value.trim() || '';
    openInventoryDrawer(null, { fromTaskDrawer: true, prefillFit });
  } else {
    previousLinkedInventoryId = val;
  }
});

// 9. INVENTORY DRAWER (ADD / EDIT)
window.openInventoryDrawer = function(itemId = null, options = {}) {
  const drawer = document.getElementById('inventoryDrawer');
  const title = document.getElementById('inventoryDrawerTitle');
  const deleteBtn = document.getElementById('btnDeleteInventory');

  isCreatingPartFromTaskDrawer = Boolean(!itemId && options.fromTaskDrawer);

  if (itemId) {
    const item = inventoryItems.find(i => i.id === itemId);
    if (!item) return;
    title.innerText = 'Edit Spare Part';
    document.getElementById('editInventoryId').value = item.id;
    document.getElementById('invNameInput').value = item.name || '';
    document.getElementById('invFitInput').value = item.unitFit || '';
    document.getElementById('invQtyInput').value = item.qtyOnHand || 0;
    document.getElementById('invParInput').value = item.qtyMinPar || 1;
    document.getElementById('invLocationInput').value = item.location || '';
    document.getElementById('invVendorInput').value = item.vendor || '';
    document.getElementById('invPriceInput').value = item.targetPriceCad || '';
    document.getElementById('invBarcodeInput').value = item.barcode || '';
    deleteBtn.classList.remove('hidden');
  } else {
    title.innerText = 'New Spare Part';
    document.getElementById('editInventoryId').value = '';
    document.getElementById('invNameInput').value = '';
    document.getElementById('invFitInput').value = options.prefillFit || '';
    document.getElementById('invQtyInput').value = '1';
    document.getElementById('invParInput').value = '1';
    document.getElementById('invLocationInput').value = 'Utility Room > Overhead Rack';
    document.getElementById('invVendorInput').value = 'Canadian Tire';
    document.getElementById('invPriceInput').value = '';
    document.getElementById('invBarcodeInput').value = '';
    deleteBtn.classList.add('hidden');
  }

  drawer.classList.remove('hidden');
};

window.closeInventoryDrawer = function() {
  document.getElementById('inventoryDrawer').classList.add('hidden');
  isCreatingPartFromTaskDrawer = false;
};

window.setInvLocation = function(val) {
  document.getElementById('invLocationInput').value = val;
};

window.adjustDrawerStock = function(delta) {
  const input = document.getElementById('invQtyInput');
  input.value = Math.max(0, (parseInt(input.value) || 0) + delta);
};

window.saveInventoryFromDrawer = async function() {
  const id = document.getElementById('editInventoryId').value;
  const name = document.getElementById('invNameInput').value.trim();
  const unitFit = document.getElementById('invFitInput').value.trim();
  const qtyOnHand = parseInt(document.getElementById('invQtyInput').value) || 0;
  const qtyMinPar = parseInt(document.getElementById('invParInput').value) || 1;
  const location = document.getElementById('invLocationInput').value.trim() || 'Utility Room';
  const vendor = document.getElementById('invVendorInput').value.trim() || 'Local';
  const targetPriceCad = parseFloat(document.getElementById('invPriceInput').value) || 0;
  const barcode = document.getElementById('invBarcodeInput').value.trim();

  if (!name) {
    alert('Please enter a part name.');
    return;
  }

  const payload = {
    name, unitFit, qtyOnHand, qtyMinPar, location, vendor, targetPriceCad, barcode
  };

  if (id) {
    await db.collection('inventory_items').doc(id).update(payload);
  } else {
    const docRef = await db.collection('inventory_items').add(payload);
    if (isCreatingPartFromTaskDrawer) {
      pendingLinkedInventoryId = docRef.id;
      previousLinkedInventoryId = docRef.id;
      const select = document.getElementById('taskLinkedInventorySelect');
      if (select) {
        if (!Array.from(select.options).some(opt => opt.value === docRef.id)) {
          const opt = document.createElement('option');
          opt.value = docRef.id;
          opt.textContent = `${name} (${qtyOnHand} on hand)`;
          select.appendChild(opt);
        }
        select.value = docRef.id;
      }
    }
  }

  closeInventoryDrawer();
};

window.deleteCurrentInventory = async function() {
  const id = document.getElementById('editInventoryId').value;
  if (!id) return;
  if (!confirm('Permanently delete this spare part from stock?')) return;
  await db.collection('inventory_items').doc(id).delete();
  closeInventoryDrawer();
};

// 10. COMPLETE SERVICE WORKFLOW (WITH DATE FLEXIBILITY)
window.openCompleteModal = function(taskId) {
  selectedTask = activeTasks.find(t => t.id === taskId);
  if (!selectedTask) return;

  document.getElementById('modalTaskTitle').innerText = selectedTask.title;
  document.getElementById('modalAssetSub').innerText = selectedTask.assetName;

  setServiceDate('today');

  const notice = document.getElementById('modalConsumableNotice');
  const linked = inventoryItems.find(i => i.id === selectedTask.linkedInventoryId);

  if (linked) {
    const qty = selectedTask.qtyRequired || 1;
    notice.innerHTML = `
      <div class="text-sky-300 font-semibold">📦 Uses 1x ${linked.name}</div>
      <div class="text-slate-400">Stock will auto-decrement from ${linked.qtyOnHand} → ${Math.max(0, linked.qtyOnHand - qty)} (${linked.location})</div>
    `;
    notice.classList.remove('hidden');
  } else {
    notice.classList.add('hidden');
  }

  document.getElementById('taskModal').classList.remove('hidden');
};

window.setServiceDate = function(preset) {
  const dateInput = document.getElementById('modalServiceDate');
  const btnToday = document.getElementById('btnDateToday');
  const btnYesterday = document.getElementById('btnDateYesterday');

  const targetDate = new Date();
  if (preset === 'yesterday') {
    targetDate.setDate(targetDate.getDate() - 1);
    btnYesterday.className = "flex-1 py-1.5 bg-sky-600 text-white rounded-lg text-xs font-semibold";
    btnToday.className = "flex-1 py-1.5 bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold";
  } else {
    btnToday.className = "flex-1 py-1.5 bg-sky-600 text-white rounded-lg text-xs font-semibold";
    btnYesterday.className = "flex-1 py-1.5 bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold";
  }

  dateInput.value = targetDate.toISOString().split('T')[0];
};

window.closeModal = function() {
  document.getElementById('taskModal').classList.add('hidden');
  document.getElementById('modalNotesInput').value = '';
  document.getElementById('modalPhotoInput').value = '';
  selectedTask = null;
};

function compressImage(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 800;
        let width = img.width;
        let height = img.height;

        if (width > height && width > maxDim) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else if (height > maxDim) {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.6));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

document.getElementById('btnConfirmComplete')?.addEventListener('click', async () => {
  if (!selectedTask) return;
  const btn = document.getElementById('btnConfirmComplete');
  btn.innerText = 'Logging...';
  btn.disabled = true;

  try {
    const serviceDateVal = document.getElementById('modalServiceDate').value;
    const completedDateStr = serviceDateVal || toDateStr(new Date());
    const completedDate = new Date(completedDateStr);
    const nextDueISO = dateStrToFirestoreISO(
      addDaysAvoidingFriSat(completedDateStr, selectedTask.intervalDays || 30)
    );

    let photoData = null;
    const file = document.getElementById('modalPhotoInput').files[0];
    if (file) {
      photoData = await compressImage(file);
    }

    const linked = inventoryItems.find(i => i.id === selectedTask.linkedInventoryId);

    await db.collection('task_logs').add({
      taskId: selectedTask.id,
      taskTitle: selectedTask.title,
      assetName: selectedTask.assetName,
      completedDate: completedDate.toISOString(),
      consumedPartName: linked ? linked.name : null,
      notes: document.getElementById('modalNotesInput').value,
      photoBase64: photoData
    });

    await db.collection('maintenance_tasks').doc(selectedTask.id).update({
      lastCompletedDate: completedDate.toISOString(),
      nextDueDate: nextDueISO
    });

    if (selectedTask.linkedInventoryId) {
      const itemRef = db.collection('inventory_items').doc(selectedTask.linkedInventoryId);
      await db.runTransaction(async (transaction) => {
        const itemDoc = await transaction.get(itemRef);
        if (itemDoc.exists) {
          const current = itemDoc.data().qtyOnHand || 0;
          const req = selectedTask.qtyRequired || 1;
          transaction.update(itemRef, { qtyOnHand: Math.max(0, current - req) });
        }
      });
    }

    closeModal();
  } catch (err) {
    alert('Error logging service: ' + err.message);
  } finally {
    btn.innerText = 'Log Completion & Reset Cycle';
    btn.disabled = false;
  }
});

// 11. LIGHTBOX VIEWER
window.openPhotoLightbox = function(src) {
  document.getElementById('lightboxImg').src = src;
  document.getElementById('photoLightbox').classList.remove('hidden');
};

window.closePhotoLightbox = function() {
  document.getElementById('photoLightbox').classList.add('hidden');
  document.getElementById('lightboxImg').src = '';
};

// 12. BARCODE SCANNER & PAIRING
function startScanner() {
  if (html5QrCode) return;
  html5QrCode = new Html5Qrcode("reader");
  html5QrCode.start(
    { facingMode: "environment" },
    { fps: 10, qrbox: { width: 250, height: 180 } },
    (decodedText) => {
      handleScannedBarcode(decodedText);
      html5QrCode.stop().then(() => { html5QrCode = null; });
    },
    () => {}
  );
}

function handleScannedBarcode(barcode) {
  const resultDiv = document.getElementById('scanResult');
  resultDiv.classList.remove('hidden');

  const match = inventoryItems.find(i => i.barcode === barcode);
  if (match) {
    resultDiv.innerHTML = `
      <div class="space-y-1">
        <span class="text-xs font-bold text-emerald-400">✓ ITEM MATCHED</span>
        <h4 class="font-bold text-white text-sm">${match.name}</h4>
        <p class="text-xs text-slate-300">Stock at Home: <b class="text-white">${match.qtyOnHand}</b> (Min Par: ${match.qtyMinPar})</p>
        <p class="text-xs text-slate-400">Location: ${match.location}</p>
        <button onclick="adjustInventory('${match.id}', 1)" class="mt-2 w-full py-2 bg-sky-600 rounded-lg text-white font-bold text-xs">
          +1 Restock (${match.qtyOnHand + 1})
        </button>
      </div>`;
  } else {
    resultDiv.innerHTML = `
      <div class="space-y-2">
        <span class="text-xs font-bold text-amber-400">UNMAPPED BARCODE</span>
        <p class="text-xs font-mono text-slate-300">${barcode}</p>
        <p class="text-xs text-slate-400">What would you like to pair this barcode to?</p>
        <div class="pt-1 flex gap-2">
          <button onclick="pairBarcodeToNew('${barcode}')" class="flex-1 py-2 bg-sky-600 rounded-lg text-white font-bold text-xs">
            + Create New Part
          </button>
        </div>
      </div>`;
  }
}

window.pairBarcodeToNew = function(barcode) {
  openInventoryDrawer();
  document.getElementById('invBarcodeInput').value = barcode;
  switchTab('inventory');
};

// 13. TAB NAVIGATION
window.switchTab = function(tabName) {
  ['tasks', 'calendar', 'inventory', 'history', 'scanner', 'settings'].forEach(t => {
    document.getElementById(`view${t.charAt(0).toUpperCase() + t.slice(1)}`)?.classList.add('hidden');
    const btn = document.getElementById(`tabBtn-${t}`);
    if (btn) {
      btn.classList.remove('text-sky-400');
      btn.classList.add('text-slate-400');
    }
  });

  document.getElementById(`view${tabName.charAt(0).toUpperCase() + tabName.slice(1)}`)?.classList.remove('hidden');
  const activeBtn = document.getElementById(`tabBtn-${tabName}`);
  if (activeBtn) {
    activeBtn.classList.remove('text-slate-400');
    activeBtn.classList.add('text-sky-400');
  }

  if (tabName === 'calendar') {
    renderCalendar();
  }

  if (tabName === 'scanner') {
    startScanner();
  } else if (html5QrCode) {
    html5QrCode.stop().then(() => { html5QrCode = null; });
  }
};

document.getElementById('inventorySearchInput')?.addEventListener('input', renderInventory);

// 14. SEED STARTER EQUIPMENT (Tools Tab)
document.getElementById('btnSeedData')?.addEventListener('click', async () => {
  if (!confirm('Populate starter equipment and spare parts?')) return;
  const batch = db.batch();

  const f1 = db.collection('inventory_items').doc('item-furnace-filter');
  batch.set(f1, {
    name: '16x25x4 Furnace Filter (MERV 11)',
    unitFit: 'Carrier Infinity Plenum',
    qtyOnHand: 1,
    qtyMinPar: 1,
    location: 'Utility Room > Overhead Rack',
    vendor: 'Canadian Tire',
    targetPriceCad: 29.99,
    barcode: '012345678905'
  });

  const f2 = db.collection('inventory_items').doc('item-ispring-sediment');
  batch.set(f2, {
    name: 'Stage 1 Sediment Filter (4.5"x10" 5µm)',
    unitFit: 'iSpring WGB32BM Housing 1',
    qtyOnHand: 2,
    qtyMinPar: 2,
    location: 'Utility Room > Shelf B > Bin 2',
    vendor: 'Amazon',
    targetPriceCad: 18.99,
    barcode: '078912345678'
  });

  const t1 = db.collection('maintenance_tasks').doc('task-sediment-filter');
  batch.set(t1, {
    assetName: 'Whole-House Water System',
    title: 'Replace Stage 1 Sediment Cartridge',
    intervalDays: 90,
    lastCompletedDate: new Date().toISOString(),
    nextDueDate: dateStrToFirestoreISO(addDaysAvoidingFriSat(new Date(), 90)),
    linkedInventoryId: 'item-ispring-sediment',
    qtyRequired: 1,
    memo: 'Shut inlet valve first. Release pressure button on top of cap.'
  });

  const t2 = db.collection('maintenance_tasks').doc('task-furnace-filter');
  batch.set(t2, {
    assetName: 'HVAC Air Handler',
    title: 'Replace 16x25x4 Media Filter',
    intervalDays: 30,
    lastCompletedDate: new Date().toISOString(),
    nextDueDate: dateStrToFirestoreISO(addDaysAvoidingFriSat(new Date(), 30)),
    linkedInventoryId: 'item-furnace-filter',
    qtyRequired: 1,
    memo: 'Check airflow arrow points toward blower cabinet.'
  });

  const t3 = db.collection('maintenance_tasks').doc('task-flush-water-tank');
  batch.set(t3, {
    assetName: 'Hot Water Tank',
    title: 'Drain & Flush Sediment',
    intervalDays: 180,
    lastCompletedDate: new Date().toISOString(),
    nextDueDate: dateStrToFirestoreISO(addDaysAvoidingFriSat(new Date(), 120)),
    memo: 'Connect 3/4" hose, drain 5 gallons into bucket until clear.'
  });

  await batch.commit();
  alert('Starter profiles loaded!');
  switchTab('tasks');
});

// ==========================================
// 15. GEMINI AI ASSISTANT (TOOL-ENABLED)
// ==========================================
const GEMINI_KEY_STORAGE = 'homehub_gemini_api_key';
const GEMINI_MODEL_STORAGE = 'homehub_gemini_model';
const GEMINI_EXTRA_MODELS_STORAGE = 'homehub_gemini_extra_models';
const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const FREE_GEMINI_MODELS = [
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Free — Default)', shortLabel: 'Gemini 3.8 Flash (Free)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Free — Fastest)', shortLabel: 'Gemini 3.5 Flash-Lite (Fastest)' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash (Free — Balanced)', shortLabel: 'Gemini 3.6 Flash (Balanced)' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Free — Agentic)', shortLabel: 'Gemini 4 Hydrogen (Agentic)' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview (Free)', shortLabel: 'Gemini 3 Flash Preview' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite (Free — Legacy)', shortLabel: 'Gemini 2.5 Flash-Lite' }
];
const GEMINI_TIMEOUT_MS = 20000;
const MAX_GEMINI_TOOL_TURNS = 3;

let geminiApiHistory = [];
let geminiUiMessages = [];
let geminiPendingDeletes = {};
let geminiDeleteCounter = 0;
let geminiIsSending = false;
let geminiSpeechRecognition = null;
let geminiIsListening = false;

function sanitizeGeminiApiKey(raw) {
  return String(raw || '').replace(/[\r\n\t\s]+/g, '').trim();
}

function isValidHeaderApiKey(key) {
  return Boolean(key) && /^[\x21-\x7E]+$/.test(key);
}

function getGeminiApiKey() {
  const cleaned = sanitizeGeminiApiKey(localStorage.getItem(GEMINI_KEY_STORAGE));
  return isValidHeaderApiKey(cleaned) ? cleaned : '';
}

function getAllGeminiModels() {
  let extras = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(GEMINI_EXTRA_MODELS_STORAGE) || '[]');
    if (Array.isArray(parsed)) extras = parsed.filter(m => m && typeof m.id === 'string');
  } catch (_) {
    extras = [];
  }
  const seen = new Set(FREE_GEMINI_MODELS.map(m => m.id));
  const merged = [...FREE_GEMINI_MODELS];
  for (const m of extras) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      merged.push(m);
    }
  }
  return merged;
}

function getGeminiModel() {
  const saved = (localStorage.getItem(GEMINI_MODEL_STORAGE) || '').trim();
  const all = getAllGeminiModels();
  return all.some(m => m.id === saved) ? saved : DEFAULT_GEMINI_MODEL;
}

function renderGeminiModelSelectOptions() {
  const models = getAllGeminiModels();
  const currentModel = getGeminiModel();

  const toolsSelect = document.getElementById('geminiModelSelect');
  if (toolsSelect) {
    toolsSelect.innerHTML = models
      .map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label || m.id)}</option>`)
      .join('');
    toolsSelect.value = currentModel;
  }

  const drawerSelect = document.getElementById('geminiDrawerModelSelect');
  if (drawerSelect) {
    drawerSelect.innerHTML = models
      .map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.shortLabel || m.label || m.id)}</option>`)
      .join('');
    drawerSelect.value = currentModel;
  }
}

window.setGeminiModel = function(modelId) {
  const cleaned = String(modelId || '').trim();
  if (!cleaned) return;
  localStorage.setItem(GEMINI_MODEL_STORAGE, cleaned);
  syncGeminiSettingsUI();
};

function syncGeminiSettingsUI() {
  const key = getGeminiApiKey();

  const keyInput = document.getElementById('geminiApiKeyInput');
  const badge = document.getElementById('geminiKeyStatusBadge');
  const clearBtn = document.getElementById('btnClearGeminiKey');
  const setupBanner = document.getElementById('geminiSetupBanner');

  if (keyInput && document.activeElement !== keyInput) {
    keyInput.value = key ? '••••••••••••••••' : '';
  }

  renderGeminiModelSelectOptions();

  if (key) {
    if (badge) {
      badge.innerText = 'Connected';
      badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
    }
    clearBtn?.classList.remove('hidden');
    setupBanner?.classList.add('hidden');
  } else {
    if (badge) {
      badge.innerText = 'Not Set';
      badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-700 text-slate-400';
    }
    clearBtn?.classList.add('hidden');
    setupBanner?.classList.remove('hidden');
  }
}

window.refreshGeminiModels = async function() {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    alert('Save your Gemini API key first to refresh available models.');
    return;
  }
  const btn = document.getElementById('btnRefreshGeminiModels');
  const prevText = btn?.innerText || '↻ Refresh list';
  if (btn) {
    btn.innerText = 'Refreshing...';
    btn.disabled = true;
  }

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal
    });
    const raw = await res.text();
    const data = raw ? JSON.parse(raw) : {};
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${data?.error?.message || res.statusText}`);
    }

    const skipPattern = /(tts|image|live|embedding|imagen|veo|transcribe|aqa|robotics|computer-use|carbon|neon|argon|pro-preview)/i;
    const extras = (data.models || [])
      .filter(m =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        typeof m.name === 'string' &&
        /^models\/(gemini|gemma)-/i.test(m.name) &&
        !skipPattern.test(m.name)
      )
      .map(m => {
        const id = m.name.replace(/^models\//, '');
        const display = m.displayName ? `${m.displayName} (${id})` : id;
        return { id, label: display, shortLabel: m.displayName || id };
      });

    localStorage.setItem(GEMINI_EXTRA_MODELS_STORAGE, JSON.stringify(extras));
    syncGeminiSettingsUI();
    alert(`Model list updated! ${getAllGeminiModels().length} models available.`);
  } catch (err) {
    alert(`Could not refresh models: ${err.message}`);
  } finally {
    clearTimeout(timerId);
    if (btn) {
      btn.innerText = prevText;
      btn.disabled = false;
    }
  }
};

window.saveGeminiSettings = function() {
  const keyInput = document.getElementById('geminiApiKeyInput');
  const modelSelect = document.getElementById('geminiModelSelect');
  const rawInput = (keyInput?.value || '').trim();

  if (rawInput && !rawInput.startsWith('••')) {
    const cleanedKey = sanitizeGeminiApiKey(rawInput);
    if (!isValidHeaderApiKey(cleanedKey)) {
      alert('That API key contains invalid characters. Please paste the exact key from Google AI Studio.');
      return;
    }
    localStorage.setItem(GEMINI_KEY_STORAGE, cleanedKey);
  }
  if (modelSelect?.value) {
    localStorage.setItem(GEMINI_MODEL_STORAGE, modelSelect.value);
  }

  syncGeminiSettingsUI();
  alert('Gemini settings saved on this device.');
};

window.saveGeminiQuickKey = function() {
  const input = document.getElementById('geminiQuickKeyInput');
  const cleanedKey = sanitizeGeminiApiKey(input?.value);
  if (!cleanedKey) {
    alert('Please paste your Gemini API key from Google AI Studio.');
    return;
  }
  if (!isValidHeaderApiKey(cleanedKey)) {
    alert('That API key contains invalid characters. Please paste the exact key from Google AI Studio.');
    return;
  }
  localStorage.setItem(GEMINI_KEY_STORAGE, cleanedKey);
  if (input) input.value = '';
  syncGeminiSettingsUI();
  renderGeminiMessages();
  document.getElementById('geminiPromptInput')?.focus();
};

window.clearGeminiApiKey = function() {
  if (!confirm('Remove the saved Gemini API key from this device?')) return;
  localStorage.removeItem(GEMINI_KEY_STORAGE);
  syncGeminiSettingsUI();
};

window.openGeminiDrawer = function() {
  syncGeminiSettingsUI();
  renderGeminiMessages();
  document.getElementById('geminiDrawer')?.classList.remove('hidden');
  lucide.createIcons();
  if (getGeminiApiKey()) {
    setTimeout(() => document.getElementById('geminiPromptInput')?.focus(), 80);
  }
};

window.closeGeminiDrawer = function() {
  if (geminiIsListening && geminiSpeechRecognition) {
    try { geminiSpeechRecognition.stop(); } catch (_) {}
  }
  document.getElementById('geminiDrawer')?.classList.add('hidden');
};

window.resetGeminiChat = function() {
  geminiApiHistory = [];
  geminiUiMessages = [];
  geminiPendingDeletes = {};
  renderGeminiMessages();
};

window.useGeminiSuggestion = function(promptText) {
  const input = document.getElementById('geminiPromptInput');
  if (!input) return;
  input.value = promptText;
  sendGeminiMessage();
};

function formatGeminiText(text) {
  const safe = escapeHtml(text || '');
  return safe
    .replace(/\*\*(.+?)\*\*/g, '<strong class="text-white font-semibold">$1</strong>')
    .replace(/`([^`]+)`/g, '<code class="px-1 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[11px]">$1</code>')
    .replace(/\n/g, '<br>');
}

function renderGeminiMessages() {
  const container = document.getElementById('geminiMessages');
  if (!container) return;

  if (geminiUiMessages.length === 0) {
    container.innerHTML = `
      <div class="py-4 space-y-4">
        <div class="text-center space-y-1">
          <div class="w-11 h-11 rounded-2xl bg-indigo-500/15 text-indigo-400 mx-auto flex items-center justify-center">
            <i data-lucide="sparkles" class="w-5 h-5"></i>
          </div>
          <h4 class="text-sm font-bold text-white">Ask Gemini to manage Home Hub</h4>
          <p class="text-xs text-slate-400 max-w-xs mx-auto">
            Update due dates, add or edit tasks, log completed services, or add & adjust spare parts. Deletes always ask you to confirm first.
          </p>
        </div>

        <div class="grid grid-cols-1 gap-2">
          <button type="button" onclick="useGeminiSuggestion('What maintenance tasks are coming up next?')"
            class="text-left px-3.5 py-2.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 border border-slate-700/70 text-xs text-slate-300 transition">
            "What maintenance tasks are coming up next?"
          </button>
          <button type="button" onclick="useGeminiSuggestion('Move the furnace filter task to next Sunday')"
            class="text-left px-3.5 py-2.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 border border-slate-700/70 text-xs text-slate-300 transition">
            "Move the furnace filter task to next Sunday"
          </button>
          <button type="button" onclick="useGeminiSuggestion('Add 2x 16x25x1 furnace filters to spares in Utility Room')"
            class="text-left px-3.5 py-2.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 border border-slate-700/70 text-xs text-slate-300 transition">
            "Add 2x 16x25x1 furnace filters to spares in Utility Room"
          </button>
          <button type="button" onclick="useGeminiSuggestion('Check which spare parts are low or need reorder')"
            class="text-left px-3.5 py-2.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 border border-slate-700/70 text-xs text-slate-300 transition">
            "Check which spare parts are low or need reorder"
          </button>
        </div>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  container.innerHTML = geminiUiMessages.map((msg, msgIdx) => {
    if (msg.role === 'user') {
      return `
        <div class="flex justify-end">
          <div class="max-w-[85%] bg-indigo-600 text-white rounded-2xl rounded-br-md px-3.5 py-2.5 text-xs leading-relaxed shadow-sm">
            ${escapeHtml(msg.text).replace(/\n/g, '<br>')}
          </div>
        </div>
      `;
    }

    if (msg.role === 'loading') {
      return `
        <div class="flex justify-start">
          <div class="bg-slate-900/90 border border-slate-700/80 text-slate-400 rounded-2xl rounded-bl-md px-3.5 py-2.5 text-xs flex items-center gap-2">
            <span class="w-2 h-2 rounded-full bg-indigo-400 animate-ping"></span>
            <span>${escapeHtml(msg.text || 'Thinking...')}</span>
          </div>
        </div>
      `;
    }

    const actionsHtml = (msg.actions && msg.actions.length > 0)
      ? `<div class="space-y-1 mb-2">${msg.actions.map(act => `
          <div class="text-[11px] px-2.5 py-1.5 rounded-xl ${act.error ? 'bg-rose-500/15 border border-rose-500/30 text-rose-300' : 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-300'} font-medium">
            ${act.error ? '⚠ ' : '✓ '}${escapeHtml(act.label)}
          </div>
        `).join('')}</div>`
      : '';

    const deletesHtml = (msg.deleteIds && msg.deleteIds.length > 0)
      ? `<div class="space-y-2 mt-2.5">${msg.deleteIds.map(delId => {
          const d = geminiPendingDeletes[delId];
          if (!d) return '';
          if (d.status === 'deleted') {
            return `<div class="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-300 font-semibold">✓ Deleted ${escapeHtml(d.label)}</div>`;
          }
          if (d.status === 'cancelled') {
            return `<div class="p-2.5 rounded-xl bg-slate-800 border border-slate-700 text-[11px] text-slate-400">Cancelled delete for ${escapeHtml(d.label)}</div>`;
          }
          return `
            <div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-2">
              <div class="text-[11px] text-rose-200 font-semibold">Confirm Delete: ${escapeHtml(d.label)}</div>
              ${d.reason ? `<div class="text-[10px] text-rose-300/80">${escapeHtml(d.reason)}</div>` : ''}
              <div class="flex gap-2">
                <button type="button" onclick="confirmGeminiDelete('${delId}')" class="flex-1 py-1.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-lg text-[11px] active:scale-95 transition">
                  Confirm Delete
                </button>
                <button type="button" onclick="cancelGeminiDelete('${delId}')" class="px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-slate-200 font-semibold rounded-lg text-[11px] active:scale-95 transition">
                  Cancel
                </button>
              </div>
            </div>
          `;
        }).join('')}</div>`
      : '';

    const retryHtml = (msg.isError && msg.retryPrompt)
      ? (() => {
          const failedModel = msg.failedModel || getGeminiModel();
          const backups = FREE_GEMINI_MODELS.filter(m => m.id !== failedModel).slice(0, 3);
          return `
            <div class="mt-2.5 pt-2 border-t border-rose-500/20 space-y-1.5">
              <div class="text-[10px] text-slate-400 font-semibold uppercase tracking-wide">Switch free model &amp; retry:</div>
              <div class="flex flex-wrap gap-1.5">
                ${backups.map(m => `
                  <button type="button" onclick="switchGeminiModelAndRetry('${escapeHtml(m.id)}', ${msgIdx})"
                    class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 border border-slate-600 hover:border-indigo-500 text-[11px] text-slate-200 hover:text-white font-semibold transition active:scale-95">
                    ${escapeHtml(m.shortLabel)}
                  </button>
                `).join('')}
              </div>
            </div>
          `;
        })()
      : '';

    return `
      <div class="flex justify-start">
        <div class="max-w-[90%] bg-slate-900/90 border ${msg.isError ? 'border-rose-500/40 text-rose-300' : 'border-slate-700/80 text-slate-200'} rounded-2xl rounded-bl-md px-3.5 py-2.5 text-xs leading-relaxed">
          ${actionsHtml}
          <div>${formatGeminiText(msg.text)}</div>
          ${deletesHtml}
          ${retryHtml}
        </div>
      </div>
    `;
  }).join('');

  container.scrollTop = container.scrollHeight;
  lucide.createIcons();
}

window.switchGeminiModelAndRetry = function(modelId, msgIdx) {
  const msg = geminiUiMessages[msgIdx];
  const promptText = msg?.retryPrompt;
  setGeminiModel(modelId);
  if (!promptText) return;
  const input = document.getElementById('geminiPromptInput');
  if (input) {
    input.value = promptText;
    sendGeminiMessage();
  }
};

window.confirmGeminiDelete = async function(delId) {
  const entry = geminiPendingDeletes[delId];
  if (!entry || entry.status !== 'pending') return;
  try {
    await db.collection(entry.collection).doc(entry.id).delete();
    entry.status = 'deleted';
    renderGeminiMessages();
  } catch (err) {
    alert('Failed to delete: ' + err.message);
  }
};

window.cancelGeminiDelete = function(delId) {
  const entry = geminiPendingDeletes[delId];
  if (!entry || entry.status !== 'pending') return;
  entry.status = 'cancelled';
  renderGeminiMessages();
};

const GEMINI_TOOL_DECLARATIONS = [
  {
    name: 'create_task',
    description: 'Create a new recurring home maintenance task. Due dates on Friday or Saturday are automatically pushed to Sunday.',
    parameters: {
      type: 'OBJECT',
      properties: {
        assetName: { type: 'STRING', description: 'Equipment or system name (e.g. Furnace, Water Softener, Dishwasher)' },
        title: { type: 'STRING', description: 'Task action title (e.g. Replace 16x25x1 Filter)' },
        intervalDays: { type: 'INTEGER', description: 'Repeat interval in days (default 30)' },
        nextDueDate: { type: 'STRING', description: 'Next due date in YYYY-MM-DD format (optional; defaults to today + intervalDays)' },
        linkedInventoryId: { type: 'STRING', description: 'Optional inventory item ID from the spares list to link' },
        qtyRequired: { type: 'INTEGER', description: 'Quantity of linked part consumed per service (default 1)' },
        memo: { type: 'STRING', description: 'Optional notes or instructions' }
      },
      required: ['assetName', 'title']
    }
  },
  {
    name: 'update_task',
    description: 'Update an existing maintenance task (change due date, title, equipment name, repeat interval, linked spare part, or notes). Friday/Saturday due dates are automatically pushed to Sunday.',
    parameters: {
      type: 'OBJECT',
      properties: {
        taskId: { type: 'STRING', description: 'Exact ID of the task from the current tasks list' },
        assetName: { type: 'STRING', description: 'Updated equipment/system name' },
        title: { type: 'STRING', description: 'Updated task title' },
        intervalDays: { type: 'INTEGER', description: 'Updated repeat interval in days' },
        nextDueDate: { type: 'STRING', description: 'Updated next due date in YYYY-MM-DD format' },
        linkedInventoryId: { type: 'STRING', description: 'Inventory item ID to link, or empty string "" to unlink' },
        qtyRequired: { type: 'INTEGER', description: 'Updated quantity of linked part required' },
        memo: { type: 'STRING', description: 'Updated notes/instructions' }
      },
      required: ['taskId']
    }
  },
  {
    name: 'complete_task',
    description: 'Log a maintenance task as completed, create a service proof log in Vault, advance its next due date by intervalDays (pushing Fri/Sat to Sunday), and auto-decrement its linked spare part stock.',
    parameters: {
      type: 'OBJECT',
      properties: {
        taskId: { type: 'STRING', description: 'Exact ID of the task to mark complete' },
        completedDate: { type: 'STRING', description: 'Completion date in YYYY-MM-DD format (defaults to today)' },
        notes: { type: 'STRING', description: 'Optional service notes or readings' }
      },
      required: ['taskId']
    }
  },
  {
    name: 'create_spare_part',
    description: 'Add a new spare part or consumable to the Spares inventory list. Returns the new item ID so it can also be linked to a task.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Part name (e.g. 16x25x1 MERV 11 Furnace Filter)' },
        unitFit: { type: 'STRING', description: 'Equipment or model it fits' },
        qtyOnHand: { type: 'INTEGER', description: 'Current stock quantity on hand (default 1)' },
        qtyMinPar: { type: 'INTEGER', description: 'Minimum reorder threshold (default 1)' },
        location: { type: 'STRING', description: 'Storage location (e.g. Utility Room > Shelf B)' },
        vendor: { type: 'STRING', description: 'Preferred store/vendor (e.g. Canadian Tire, Costco, Amazon)' },
        targetPriceCad: { type: 'NUMBER', description: 'Target price in CAD' },
        barcode: { type: 'STRING', description: 'Optional UPC/barcode' }
      },
      required: ['name']
    }
  },
  {
    name: 'update_spare_part',
    description: 'Update an existing spare part in Spares inventory (name, stock quantity, relative stock change via qtyDelta, min par, location, vendor, price, fit, or barcode).',
    parameters: {
      type: 'OBJECT',
      properties: {
        itemId: { type: 'STRING', description: 'Exact ID of the spare part from the current spares list' },
        name: { type: 'STRING', description: 'Updated part name' },
        unitFit: { type: 'STRING', description: 'Updated equipment fit' },
        qtyOnHand: { type: 'INTEGER', description: 'Set exact stock quantity on hand' },
        qtyDelta: { type: 'INTEGER', description: 'Relative stock change (e.g. 2 to add 2, -1 to subtract 1)' },
        qtyMinPar: { type: 'INTEGER', description: 'Updated minimum reorder par' },
        location: { type: 'STRING', description: 'Updated storage location' },
        vendor: { type: 'STRING', description: 'Updated vendor' },
        targetPriceCad: { type: 'NUMBER', description: 'Updated target price in CAD' },
        barcode: { type: 'STRING', description: 'Updated barcode/UPC' }
      },
      required: ['itemId']
    }
  },
  {
    name: 'request_delete_item',
    description: 'Request user confirmation to permanently delete a maintenance task, spare part, or service log. Does NOT delete immediately; displays a Confirm Delete button to the user.',
    parameters: {
      type: 'OBJECT',
      properties: {
        collection: {
          type: 'STRING',
          enum: ['maintenance_tasks', 'inventory_items', 'task_logs'],
          description: 'Firestore collection containing the record'
        },
        id: { type: 'STRING', description: 'Exact document ID to delete' },
        reason: { type: 'STRING', description: 'Short explanation shown in the confirmation card' }
      },
      required: ['collection', 'id']
    }
  }
];

function buildGeminiSystemPrompt() {
  const todayStr = toDateStr(new Date());
  const todayWeekday = parseLocalDate(todayStr).toLocaleDateString('en-CA', { weekday: 'long' });

  const tasksSummary = activeTasks.map(t => {
    const dueStr = avoidFriSat(t.nextDueDate);
    const wd = parseLocalDate(dueStr).toLocaleDateString('en-CA', { weekday: 'short' });
    return {
      id: t.id,
      assetName: t.assetName || '',
      title: t.title || '',
      intervalDays: t.intervalDays || 30,
      nextDueDate: `${dueStr} (${wd})`,
      linkedInventoryId: t.linkedInventoryId || null,
      memo: t.memo || ''
    };
  });

  const sparesSummary = inventoryItems.map(i => ({
    id: i.id,
    name: i.name || '',
    unitFit: i.unitFit || '',
    qtyOnHand: i.qtyOnHand ?? 0,
    qtyMinPar: i.qtyMinPar ?? 1,
    location: i.location || '',
    vendor: i.vendor || '',
    targetPriceCad: i.targetPriceCad ?? 0,
    barcode: i.barcode || ''
  }));

  const recentLogsSummary = [...maintenanceLogs]
    .sort((a, b) => new Date(b.completedDate) - new Date(a.completedDate))
    .slice(0, 15)
    .map(l => ({
      id: l.id,
      taskTitle: l.taskTitle || '',
      assetName: l.assetName || '',
      completedDate: toDateStr(l.completedDate),
      notes: l.notes || ''
    }));

  return [
    `You are the built-in Gemini Assistant inside Home Hub (a personal home maintenance & spare parts app).`,
    `Today is ${todayWeekday}, ${todayStr}.`,
    `RULES:`,
    `1. You have full access to make changes directly using your tools. When the user asks to add, update, reschedule, log completion, or adjust stock, execute the tool immediately — do NOT tell them to click buttons manually.`,
    `2. NO FRIDAY OR SATURDAY TASKS: Nothing may be scheduled on Friday or Saturday. Any due date falling on Friday or Saturday must be pushed to the following Sunday (the tools enforce this automatically too).`,
    `3. DELETES REQUIRE CONFIRMATION: Never claim a deletion is already complete. Call request_delete_item, which shows a Confirm Delete button to the user, and ask them to tap Confirm Delete.`,
    `4. You can chain multiple tool calls in one request (for example, create a spare part and then link it to a task, or update multiple tasks at once).`,
    `5. If a request is genuinely ambiguous between multiple tasks/parts, ask a quick clarifying question before modifying.`,
    `6. Keep responses concise, friendly, and clear, mentioning exact updated dates with weekday names.`,
    ``,
    `CURRENT MAINTENANCE TASKS (${tasksSummary.length}):`,
    JSON.stringify(tasksSummary),
    ``,
    `CURRENT SPARE PARTS (${sparesSummary.length}):`,
    JSON.stringify(sparesSummary),
    ``,
    `RECENT SERVICE LOGS (${recentLogsSummary.length}):`,
    JSON.stringify(recentLogsSummary)
  ].join('\n');
}

async function executeGeminiToolCall(name, args, actionsLog, deleteIds) {
  const a = args || {};

  if (name === 'create_task') {
    const assetName = String(a.assetName || '').trim();
    const title = String(a.title || '').trim();
    if (!assetName || !title) {
      return { ok: false, error: 'assetName and title are required.' };
    }
    const intervalDays = Math.max(1, parseInt(a.intervalDays, 10) || 30);
    const rawDue = a.nextDueDate ? toDateStr(a.nextDueDate) : (() => {
      const d = new Date();
      d.setDate(d.getDate() + intervalDays);
      return toDateStr(d);
    })();
    const adjustedDue = avoidFriSat(rawDue);
    const payload = {
      assetName,
      title,
      intervalDays,
      nextDueDate: `${adjustedDue}T00:00:00.000Z`,
      linkedInventoryId: a.linkedInventoryId || null,
      qtyRequired: Math.max(1, parseInt(a.qtyRequired, 10) || 1),
      memo: String(a.memo || '').trim(),
      lastCompletedDate: new Date().toISOString()
    };
    const docRef = await db.collection('maintenance_tasks').add(payload);
    const wd = parseLocalDate(adjustedDue).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    actionsLog.push({ label: `Added task "${title}" (${assetName}) — due ${wd}` });
    return {
      ok: true,
      id: docRef.id,
      ...payload,
      nextDueDateFormatted: wd,
      shiftedFromFriSat: rawDue !== adjustedDue
    };
  }

  if (name === 'update_task') {
    const taskId = String(a.taskId || '').trim();
    const existing = activeTasks.find(t => t.id === taskId);
    if (!existing) {
      return { ok: false, error: `Task ID "${taskId}" not found.` };
    }
    const updates = {};
    let shiftedFromFriSat = false;
    let formattedDue = null;

    if (a.assetName !== undefined) updates.assetName = String(a.assetName).trim();
    if (a.title !== undefined) updates.title = String(a.title).trim();
    if (a.intervalDays !== undefined) updates.intervalDays = Math.max(1, parseInt(a.intervalDays, 10) || 30);
    if (a.nextDueDate !== undefined) {
      const rawDue = toDateStr(a.nextDueDate);
      const adjustedDue = avoidFriSat(rawDue);
      shiftedFromFriSat = rawDue !== adjustedDue;
      updates.nextDueDate = `${adjustedDue}T00:00:00.000Z`;
      formattedDue = parseLocalDate(adjustedDue).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    }
    if (a.linkedInventoryId !== undefined) {
      updates.linkedInventoryId = a.linkedInventoryId ? String(a.linkedInventoryId).trim() : null;
    }
    if (a.qtyRequired !== undefined) {
      updates.qtyRequired = Math.max(1, parseInt(a.qtyRequired, 10) || 1);
    }
    if (a.memo !== undefined) updates.memo = String(a.memo).trim();

    if (Object.keys(updates).length === 0) {
      return { ok: false, error: 'No fields provided to update.' };
    }

    await db.collection('maintenance_tasks').doc(taskId).update(updates);
    const labelTitle = updates.title || existing.title;
    const summaryBits = [];
    if (formattedDue) summaryBits.push(`due ${formattedDue}`);
    if (updates.intervalDays !== undefined) summaryBits.push(`every ${updates.intervalDays}d`);
    if (updates.linkedInventoryId !== undefined) summaryBits.push(updates.linkedInventoryId ? 'linked spare part' : 'unlinked spare part');
    if (updates.memo !== undefined) summaryBits.push('updated notes');
    actionsLog.push({
      label: `Updated "${labelTitle}"${summaryBits.length ? ' (' + summaryBits.join(', ') + ')' : ''}`
    });
    return { ok: true, taskId, updates, nextDueDateFormatted: formattedDue, shiftedFromFriSat };
  }

  if (name === 'complete_task') {
    const taskId = String(a.taskId || '').trim();
    const task = activeTasks.find(t => t.id === taskId);
    if (!task) {
      return { ok: false, error: `Task ID "${taskId}" not found.` };
    }
    const completedDateStr = a.completedDate ? toDateStr(a.completedDate) : toDateStr(new Date());
    const completedDateISO = `${completedDateStr}T00:00:00.000Z`;
    const nextDueStr = addDaysAvoidingFriSat(completedDateStr, task.intervalDays || 30);
    const nextDueISO = `${nextDueStr}T00:00:00.000Z`;
    const linked = inventoryItems.find(i => i.id === task.linkedInventoryId);

    await db.collection('task_logs').add({
      taskId: task.id,
      taskTitle: task.title,
      assetName: task.assetName,
      completedDate: completedDateISO,
      consumedPartName: linked ? linked.name : null,
      notes: String(a.notes || '').trim(),
      photoBase64: null
    });

    await db.collection('maintenance_tasks').doc(task.id).update({
      lastCompletedDate: completedDateISO,
      nextDueDate: nextDueISO
    });

    let newStock = null;
    if (task.linkedInventoryId) {
      const itemRef = db.collection('inventory_items').doc(task.linkedInventoryId);
      await db.runTransaction(async (transaction) => {
        const itemDoc = await transaction.get(itemRef);
        if (itemDoc.exists) {
          const current = itemDoc.data().qtyOnHand || 0;
          const req = task.qtyRequired || 1;
          newStock = Math.max(0, current - req);
          transaction.update(itemRef, { qtyOnHand: newStock });
        }
      });
    }

    const nextWd = parseLocalDate(nextDueStr).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    actionsLog.push({ label: `Logged "${task.title}" done — next due ${nextWd}` });
    return {
      ok: true,
      taskId: task.id,
      completedDate: completedDateStr,
      nextDueDate: nextDueStr,
      nextDueDateFormatted: nextWd,
      decrementedPart: linked ? linked.name : null,
      newStock
    };
  }

  if (name === 'create_spare_part') {
    const partName = String(a.name || '').trim();
    if (!partName) {
      return { ok: false, error: 'Part name is required.' };
    }
    const payload = {
      name: partName,
      unitFit: String(a.unitFit || '').trim(),
      qtyOnHand: a.qtyOnHand !== undefined ? Math.max(0, parseInt(a.qtyOnHand, 10) || 0) : 1,
      qtyMinPar: a.qtyMinPar !== undefined ? Math.max(0, parseInt(a.qtyMinPar, 10) || 1) : 1,
      location: String(a.location || '').trim() || 'Utility Room',
      vendor: String(a.vendor || '').trim() || 'Local',
      targetPriceCad: a.targetPriceCad !== undefined ? (parseFloat(a.targetPriceCad) || 0) : 0,
      barcode: String(a.barcode || '').trim()
    };
    const docRef = await db.collection('inventory_items').add(payload);
    actionsLog.push({ label: `Added spare part "${partName}" (${payload.qtyOnHand} on hand)` });
    return { ok: true, id: docRef.id, ...payload };
  }

  if (name === 'update_spare_part') {
    const itemId = String(a.itemId || '').trim();
    const existing = inventoryItems.find(i => i.id === itemId);
    if (!existing) {
      return { ok: false, error: `Spare part ID "${itemId}" not found.` };
    }
    const updates = {};
    if (a.name !== undefined) updates.name = String(a.name).trim();
    if (a.unitFit !== undefined) updates.unitFit = String(a.unitFit).trim();
    if (a.qtyOnHand !== undefined) {
      updates.qtyOnHand = Math.max(0, parseInt(a.qtyOnHand, 10) || 0);
    } else if (a.qtyDelta !== undefined) {
      updates.qtyOnHand = Math.max(0, (existing.qtyOnHand || 0) + (parseInt(a.qtyDelta, 10) || 0));
    }
    if (a.qtyMinPar !== undefined) updates.qtyMinPar = Math.max(0, parseInt(a.qtyMinPar, 10) || 1);
    if (a.location !== undefined) updates.location = String(a.location).trim();
    if (a.vendor !== undefined) updates.vendor = String(a.vendor).trim();
    if (a.targetPriceCad !== undefined) updates.targetPriceCad = parseFloat(a.targetPriceCad) || 0;
    if (a.barcode !== undefined) updates.barcode = String(a.barcode).trim();

    if (Object.keys(updates).length === 0) {
      return { ok: false, error: 'No fields provided to update.' };
    }

    await db.collection('inventory_items').doc(itemId).update(updates);
    const labelName = updates.name || existing.name;
    const qtyNote = updates.qtyOnHand !== undefined ? ` (stock: ${updates.qtyOnHand})` : '';
    actionsLog.push({ label: `Updated spare "${labelName}"${qtyNote}` });
    return { ok: true, itemId, updates };
  }

  if (name === 'request_delete_item') {
    const collection = String(a.collection || '').trim();
    const id = String(a.id || '').trim();
    const allowed = ['maintenance_tasks', 'inventory_items', 'task_logs'];
    if (!allowed.includes(collection) || !id) {
      return { ok: false, error: 'Valid collection and id are required.' };
    }

    let label = `${collection}/${id}`;
    if (collection === 'maintenance_tasks') {
      const t = activeTasks.find(x => x.id === id);
      if (!t) return { ok: false, error: `Task ID "${id}" not found.` };
      label = `Task "${t.title}" (${t.assetName || 'General'})`;
    } else if (collection === 'inventory_items') {
      const i = inventoryItems.find(x => x.id === id);
      if (!i) return { ok: false, error: `Spare part ID "${id}" not found.` };
      label = `Spare Part "${i.name}"`;
    } else if (collection === 'task_logs') {
      const l = maintenanceLogs.find(x => x.id === id);
      if (!l) return { ok: false, error: `Log ID "${id}" not found.` };
      label = `Service Log "${l.taskTitle}" (${toDateStr(l.completedDate)})`;
    }

    const delId = `del_${++geminiDeleteCounter}`;
    geminiPendingDeletes[delId] = {
      collection,
      id,
      label,
      reason: String(a.reason || '').trim(),
      status: 'pending'
    };
    deleteIds.push(delId);
    return { ok: true, status: 'awaiting_user_confirmation', label };
  }

  return { ok: false, error: `Unknown tool "${name}".` };
}

function isNonEmptyGeminiPart(part) {
  if (!part || typeof part !== 'object') return false;
  if (part.functionCall && typeof part.functionCall.name === 'string' && part.functionCall.name.trim()) return true;
  if (part.functionResponse && typeof part.functionResponse.name === 'string' && part.functionResponse.name.trim()) return true;
  if (typeof part.text === 'string' && part.text.length > 0) return true;
  if (typeof part.thoughtSignature === 'string' && part.thoughtSignature.length > 0) return true;
  return false;
}

function sanitizeGeminiHistory(history, requireUserLast = true) {
  const cleaned = [];
  for (const turn of (Array.isArray(history) ? history : [])) {
    if (!turn || (turn.role !== 'user' && turn.role !== 'model') || !Array.isArray(turn.parts)) continue;
    const validParts = turn.parts.filter(isNonEmptyGeminiPart);
    if (validParts.length === 0) continue;
    cleaned.push({ role: turn.role, parts: validParts });
  }
  if (requireUserLast) {
    while (cleaned.length > 0 && cleaned[cleaned.length - 1].role === 'model') {
      cleaned.pop();
    }
  }
  return cleaned;
}

function withTimeout(promise, ms, label) {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(`${label} timed out after ${Math.round(ms / 1000)}s`);
      err.name = 'TimeoutError';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId));
}

async function fetchGeminiWithTimeout(endpoint, apiKey, payload, timeoutMs = GEMINI_TIMEOUT_MS) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const rawText = await response.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
      data = null;
    }

    if (!response.ok) {
      const apiStatus = data?.error?.status ? ` (${data.error.status})` : '';
      const apiMessage = data?.error?.message || rawText.trim().slice(0, 300) || response.statusText || 'Unknown API error';
      const err = new Error(`HTTP ${response.status}${apiStatus}: ${apiMessage}`);
      err.httpStatus = response.status;
      throw err;
    }

    if (!data || typeof data !== 'object') {
      throw new Error(`HTTP ${response.status}: Invalid JSON response from Gemini API.`);
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s. Tap a backup free model below or use the model menu above to switch.`);
      timeoutErr.name = 'AbortError';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timerId);
  }
}

window.sendGeminiMessage = async function() {
  if (geminiIsSending) return;

  const input = document.getElementById('geminiPromptInput');
  const sendBtn = document.getElementById('btnSendGemini');
  const promptText = (input?.value || '').trim();
  if (!promptText) return;

  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    syncGeminiSettingsUI();
    document.getElementById('geminiQuickKeyInput')?.focus();
    return;
  }

  input.value = '';
  input.style.height = 'auto';
  geminiIsSending = true;
  if (sendBtn) sendBtn.disabled = true;

  geminiUiMessages.push({ role: 'user', text: promptText });
  const loadingIdx = geminiUiMessages.push({ role: 'loading', text: 'Thinking...' }) - 1;
  renderGeminiMessages();

  const historyCheckpoint = geminiApiHistory.length;
  const actionsLog = [];
  const deleteIds = [];
  const model = getGeminiModel();

  try {
    // Clean any invalid prior history and append the new user turn
    geminiApiHistory = sanitizeGeminiHistory(geminiApiHistory, false);
    geminiApiHistory.push({ role: 'user', parts: [{ text: promptText }] });

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    let finalText = '';

    // Allow up to MAX_GEMINI_TOOL_TURNS (3) tool-calling turns + 1 final synthesis turn if needed
    for (let turn = 0; turn <= MAX_GEMINI_TOOL_TURNS; turn++) {
      const allowTools = turn < MAX_GEMINI_TOOL_TURNS;
      const contentsToSend = sanitizeGeminiHistory(geminiApiHistory, true);
      if (contentsToSend.length === 0) {
        throw new Error('Conversation history was empty.');
      }

      const systemPromptText = buildGeminiSystemPrompt();
      const requestBody = {
        systemInstruction: { parts: [{ text: systemPromptText }] },
        contents: contentsToSend,
        tools: [{ functionDeclarations: GEMINI_TOOL_DECLARATIONS }]
      };

      // thinkingLevel is supported on Gemini 3.x and 4.x models (omit for legacy 2.5 / Gemma models)
      if (/^gemini-(3|4)/i.test(model)) {
        requestBody.generationConfig = {
          thinkingConfig: { thinkingLevel: 'LOW' }
        };
      }

      if (!allowTools) {
        requestBody.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
      }

      const data = await fetchGeminiWithTimeout(endpoint, apiKey, requestBody, GEMINI_TIMEOUT_MS);

      if (data?.promptFeedback?.blockReason) {
        throw new Error(`Request blocked by Gemini safety filter (${data.promptFeedback.blockReason}).`);
      }

      const candidate = data?.candidates?.[0];
      const rawParts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
      const validModelParts = rawParts.filter(isNonEmptyGeminiPart);

      if (validModelParts.length === 0) {
        const reason = candidate?.finishReason ? ` (finishReason: ${candidate.finishReason})` : '';
        throw new Error(`Gemini returned an empty response${reason}.`);
      }

      // Preserve exact non-empty model parts (including any thoughtSignature required for Gemini 3+/4 function calling)
      geminiApiHistory.push({
        role: 'model',
        parts: validModelParts
      });

      const functionCalls = [];
      const visibleTextChunks = [];
      for (const part of validModelParts) {
        if (part.thought) continue;
        if (part.functionCall && part.functionCall.name) {
          functionCalls.push(part.functionCall);
        } else if (typeof part.text === 'string' && part.text.trim()) {
          visibleTextChunks.push(part.text.trim());
        }
      }

      if (functionCalls.length === 0 || !allowTools) {
        finalText = visibleTextChunks.join('\n').trim();
        break;
      }

      geminiUiMessages[loadingIdx].text = 'Updating Home Hub...';
      renderGeminiMessages();

      const functionResponseParts = [];
      for (const fc of functionCalls) {
        let result;
        try {
          result = await withTimeout(
            executeGeminiToolCall(fc.name, fc.args, actionsLog, deleteIds),
            GEMINI_TIMEOUT_MS,
            `Action "${fc.name}"`
          );
        } catch (toolErr) {
          actionsLog.push({ label: `Error running ${fc.name}: ${toolErr.message}`, error: true });
          result = { ok: false, error: toolErr.message };
        }
        const functionResponse = {
          name: fc.name,
          response: result && typeof result === 'object' ? result : { ok: true, value: result }
        };
        if (fc.id !== undefined && fc.id !== null && fc.id !== '') {
          functionResponse.id = fc.id;
        }
        functionResponseParts.push({ functionResponse });
      }

      if (functionResponseParts.length === 0) {
        finalText = visibleTextChunks.join('\n').trim();
        break;
      }

      geminiApiHistory.push({ role: 'user', parts: functionResponseParts });
    }

    if (!finalText) {
      finalText = actionsLog.length > 0 ? 'Done! Your updates have been saved.' : 'Done.';
    }

    geminiUiMessages[loadingIdx] = {
      role: 'model',
      text: finalText,
      actions: actionsLog,
      deleteIds
    };
  } catch (err) {
    geminiApiHistory.length = Math.min(historyCheckpoint, geminiApiHistory.length);
    const detail = err?.message || 'Unexpected error while contacting Gemini.';
    geminiUiMessages[loadingIdx] = {
      role: 'model',
      text: detail,
      actions: actionsLog,
      deleteIds,
      isError: true,
      retryPrompt: promptText,
      failedModel: model
    };
  } finally {
    geminiIsSending = false;
    if (sendBtn) sendBtn.disabled = false;
    if (geminiUiMessages[loadingIdx]?.role === 'loading') {
      geminiUiMessages[loadingIdx] = {
        role: 'model',
        text: 'Request did not complete. Please try again.',
        actions: actionsLog,
        deleteIds,
        isError: true,
        retryPrompt: promptText,
        failedModel: model
      };
    }
    renderGeminiMessages();
  }
};

// Enter to send (Shift+Enter for newline) & auto-grow textarea
document.getElementById('geminiPromptInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendGeminiMessage();
  }
});

document.getElementById('geminiPromptInput')?.addEventListener('input', (e) => {
  e.target.style.height = 'auto';
  e.target.style.height = Math.min(e.target.scrollHeight, 112) + 'px';
});

// Optional browser voice dictation (shown only if supported)
(function initGeminiVoice() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = document.getElementById('btnGeminiVoice');
  if (!SpeechRec || !btn) return;
  btn.classList.remove('hidden');

  geminiSpeechRecognition = new SpeechRec();
  geminiSpeechRecognition.lang = 'en-US';
  geminiSpeechRecognition.interimResults = false;

  geminiSpeechRecognition.onstart = () => {
    geminiIsListening = true;
    btn.classList.add('bg-rose-500/20', 'border-rose-500/50', 'text-rose-400', 'animate-pulse');
  };
  geminiSpeechRecognition.onend = () => {
    geminiIsListening = false;
    btn.classList.remove('bg-rose-500/20', 'border-rose-500/50', 'text-rose-400', 'animate-pulse');
  };
  geminiSpeechRecognition.onresult = (e) => {
    const transcript = e.results?.[0]?.[0]?.transcript || '';
    const input = document.getElementById('geminiPromptInput');
    if (input && transcript) {
      input.value = (input.value ? input.value + ' ' : '') + transcript;
      input.focus();
    }
  };
})();

window.toggleGeminiVoiceInput = function() {
  if (!geminiSpeechRecognition) return;
  if (geminiIsListening) {
    geminiSpeechRecognition.stop();
  } else {
    try { geminiSpeechRecognition.start(); } catch (_) {}
  }
};

// 16. INITIALIZATION
syncGeminiSettingsUI();
lucide.createIcons();
