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

// 15. INITIALIZATION
lucide.createIcons();
