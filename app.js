(function () {
  "use strict";

  const STORAGE_KEY = "minimal_pomo_todo_v1";
  const DEFAULT_TITLE = "Focus · 番茄钟与今日待办";
  const DURATIONS = {
    focus: 25 * 60 * 1000,
    break: 5 * 60 * 1000,
  };
  const RING_RADIUS = 116;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
  const MAX_VISIBLE_DOTS = 8;

  // ============================================================
  // Date Helpers (Always Local Timezone)
  // ============================================================
  function getLocalDateKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function formatDisplayDate(date = new Date()) {
    const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return `${month}月${day}日 ${weekdays[date.getDay()]}`;
  }

  function formatTime(ms) {
    const clampedMs = Math.max(0, ms);
    const totalSeconds = Math.ceil(clampedMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function generateId() {
    return `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  // ============================================================
  // State & Storage Layer
  // ============================================================
  function createDefaultState() {
    return {
      theme: "light",
      soundEnabled: true,
      filter: "all",
      stats: {
        date: getLocalDateKey(),
        completedPomodoros: 0,
      },
      timer: {
        mode: "focus",
        status: "idle", // 'idle' | 'running' | 'paused' | 'completed'
        remainingMs: DURATIONS.focus,
        endAt: null,
      },
      todos: [],
    };
  }

  function sanitizeState(raw) {
    const defaults = createDefaultState();
    if (!raw || typeof raw !== "object") {
      return defaults;
    }

    const theme = raw.theme === "dark" ? "dark" : "light";
    const soundEnabled = typeof raw.soundEnabled === "boolean" ? raw.soundEnabled : true;
    const filter = ["all", "active", "completed"].includes(raw.filter) ? raw.filter : "all";

    const rawStats = raw.stats && typeof raw.stats === "object" ? raw.stats : {};
    const stats = {
      date: typeof rawStats.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawStats.date)
        ? rawStats.date
        : defaults.stats.date,
      completedPomodoros:
        Number.isInteger(rawStats.completedPomodoros) && rawStats.completedPomodoros >= 0
          ? rawStats.completedPomodoros
          : 0,
    };

    const rawTimer = raw.timer && typeof raw.timer === "object" ? raw.timer : {};
    const mode = rawTimer.mode === "break" ? "break" : "focus";
    const validStatuses = ["idle", "running", "paused", "completed"];
    const status = validStatuses.includes(rawTimer.status) ? rawTimer.status : "idle";
    const maxDuration = DURATIONS[mode];
    const remainingMs =
      typeof rawTimer.remainingMs === "number" && Number.isFinite(rawTimer.remainingMs)
        ? Math.min(Math.max(0, rawTimer.remainingMs), maxDuration)
        : maxDuration;
    const endAt =
      status === "running" && typeof rawTimer.endAt === "number" && Number.isFinite(rawTimer.endAt)
        ? rawTimer.endAt
        : null;

    const timer = {
      mode,
      status: status === "running" && endAt === null ? "paused" : status,
      remainingMs,
      endAt,
    };

    const todos = Array.isArray(raw.todos)
      ? raw.todos
          .filter((item) => item && typeof item.text === "string" && item.text.trim().length > 0)
          .map((item) => ({
            id: typeof item.id === "string" && item.id ? item.id : generateId(),
            text: item.text.trim(),
            completed: Boolean(item.completed),
            createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
          }))
      : [];

    return { theme, soundEnabled, filter, stats, timer, todos };
  }

  function loadState() {
    try {
      const serialized = window.localStorage.getItem(STORAGE_KEY);
      if (!serialized) {
        return createDefaultState();
      }
      return sanitizeState(JSON.parse(serialized));
    } catch (_err) {
      return createDefaultState();
    }
  }

  function saveState() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_err) {
      // Gracefully degrade when storage is unavailable (e.g. strict privacy mode)
    }
  }

  // ============================================================
  // Web Audio Gentle Chime Engine (Zero External Audio Files)
  // ============================================================
  const SoundEngine = {
    ctx: null,

    ensureContext() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    },

    unlock() {
      try {
        this.ensureContext();
      } catch (_err) {
        // Ignore audio initialization failures
      }
    },

    playCompletionChime(mode) {
      try {
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        // Focus finished: warm ascending C5-E5-G5 chord arpeggio
        // Break finished: crisp gentle G5-C6 reminder
        const notes =
          mode === "focus"
            ? [
                { freq: 523.25, delay: 0, duration: 0.55 },
                { freq: 659.25, delay: 0.16, duration: 0.55 },
                { freq: 783.99, delay: 0.32, duration: 0.8 },
              ]
            : [
                { freq: 783.99, delay: 0, duration: 0.45 },
                { freq: 1046.5, delay: 0.18, duration: 0.7 },
              ];

        notes.forEach(({ freq, delay, duration }) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + delay);

          gain.gain.setValueAtTime(0.0001, now + delay);
          gain.gain.linearRampToValueAtTime(0.14, now + delay + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + duration);

          osc.connect(gain);
          gain.connect(ctx.destination);

          osc.start(now + delay);
          osc.stop(now + delay + duration + 0.04);
        });
      } catch (_err) {
        // Ignore playback errors when autoplay is blocked
      }
    },
  };

  // ============================================================
  // DOM References
  // ============================================================
  const dom = {
    root: document.documentElement,
    currentDate: document.getElementById("currentDate"),
    soundToggleBtn: document.getElementById("soundToggleBtn"),
    themeToggleBtn: document.getElementById("themeToggleBtn"),

    modeTabs: Array.from(document.querySelectorAll(".mode-tab")),
    progressRing: document.getElementById("progressRing"),
    timerDisplay: document.getElementById("timerDisplay"),
    timerStatusLabel: document.getElementById("timerStatusLabel"),
    completionBanner: document.getElementById("completionBanner"),
    completionMessage: document.getElementById("completionMessage"),
    nextPhaseBtn: document.getElementById("nextPhaseBtn"),
    dismissBannerBtn: document.getElementById("dismissBannerBtn"),
    startPauseBtn: document.getElementById("startPauseBtn"),
    startPauseLabel: document.getElementById("startPauseLabel"),
    resetBtn: document.getElementById("resetBtn"),
    pomoDots: document.getElementById("pomoDots"),
    pomoCount: document.getElementById("pomoCount"),

    todoSummary: document.getElementById("todoSummary"),
    todoForm: document.getElementById("todoForm"),
    todoInput: document.getElementById("todoInput"),
    filterTabs: Array.from(document.querySelectorAll(".filter-tab")),
    clearCompletedBtn: document.getElementById("clearCompletedBtn"),
    todoList: document.getElementById("todoList"),
    todoEmpty: document.getElementById("todoEmpty"),
    todoEmptyText: document.getElementById("todoEmptyText"),
    todoEmptyHint: document.getElementById("todoEmptyHint"),
  };

  // ============================================================
  // Application State
  // ============================================================
  let state = loadState();
  let tickIntervalId = null;
  let editingTodoId = null;

  // ============================================================
  // Daily Rollover Sync (Only resets Pomodoro count, keeps ALL todos)
  // ============================================================
  function syncDailyStats(referenceDate = new Date()) {
    const todayKey = getLocalDateKey(referenceDate);
    dom.currentDate.textContent = formatDisplayDate(referenceDate);

    if (state.stats.date !== todayKey) {
      state.stats.date = todayKey;
      state.stats.completedPomodoros = 0;
      saveState();
      return true;
    }
    return false;
  }

  // ============================================================
  // Timer Controller
  // ============================================================
  function stopTicker() {
    if (tickIntervalId !== null) {
      window.clearInterval(tickIntervalId);
      tickIntervalId = null;
    }
  }

  function startTicker() {
    stopTicker();
    tickIntervalId = window.setInterval(tickTimer, 250);
  }

  function completeSession({ playSound = true, finishedAt = Date.now() } = {}) {
    if (state.timer.status === "completed") return;

    stopTicker();
    const finishedMode = state.timer.mode;
    state.timer.status = "completed";
    state.timer.remainingMs = 0;
    state.timer.endAt = null;

    syncDailyStats(new Date());
    if (finishedMode === "focus") {
      // Only credit today's counter if the session actually finished today (local date)
      if (getLocalDateKey(new Date(finishedAt)) === state.stats.date) {
        state.stats.completedPomodoros += 1;
      }
    }

    saveState();
    renderTimer();

    if (playSound && state.soundEnabled) {
      SoundEngine.playCompletionChime(finishedMode);
    }
  }

  function tickTimer() {
    const dayRolledOver = syncDailyStats(new Date());
    if (state.timer.status !== "running" || state.timer.endAt === null) {
      stopTicker();
      if (dayRolledOver) renderTimer();
      return;
    }

    const left = state.timer.endAt - Date.now();
    if (left <= 0) {
      completeSession({ playSound: true, finishedAt: state.timer.endAt });
      return;
    }

    state.timer.remainingMs = left;
    renderTimer();
  }

  function hydrateTimerOnLoad() {
    syncDailyStats(new Date());

    if (state.timer.status === "running" && state.timer.endAt !== null) {
      const left = state.timer.endAt - Date.now();
      if (left <= 0) {
        // Completed while tab was closed — settle idempotently without forced autoplay sound
        completeSession({ playSound: false, finishedAt: state.timer.endAt });
      } else {
        state.timer.remainingMs = left;
        startTicker();
      }
    }
  }

  function handleStartOrPause() {
    SoundEngine.unlock();
    syncDailyStats(new Date());

    if (state.timer.status === "running") {
      const left = state.timer.endAt ? Math.max(0, state.timer.endAt - Date.now()) : state.timer.remainingMs;
      stopTicker();
      state.timer.status = "paused";
      state.timer.remainingMs = left;
      state.timer.endAt = null;
      saveState();
      renderTimer();
      return;
    }

    if (state.timer.status === "completed" || state.timer.remainingMs <= 0) {
      state.timer.remainingMs = DURATIONS[state.timer.mode];
    }

    state.timer.status = "running";
    state.timer.endAt = Date.now() + state.timer.remainingMs;
    saveState();
    startTicker();
    renderTimer();
  }

  function handleReset() {
    stopTicker();
    state.timer.status = "idle";
    state.timer.remainingMs = DURATIONS[state.timer.mode];
    state.timer.endAt = null;
    saveState();
    renderTimer();
  }

  function handleSwitchMode(nextMode) {
    if (nextMode !== "focus" && nextMode !== "break") return;
    if (state.timer.mode === nextMode && state.timer.status === "idle") return;

    stopTicker();
    state.timer.mode = nextMode;
    state.timer.status = "idle";
    state.timer.remainingMs = DURATIONS[nextMode];
    state.timer.endAt = null;
    saveState();
    renderTimer();
  }

  function handleStartNextPhase() {
    SoundEngine.unlock();
    syncDailyStats(new Date());

    const nextMode = state.timer.mode === "focus" ? "break" : "focus";
    state.timer.mode = nextMode;
    state.timer.status = "running";
    state.timer.remainingMs = DURATIONS[nextMode];
    state.timer.endAt = Date.now() + DURATIONS[nextMode];
    saveState();
    startTicker();
    renderTimer();
  }

  function handleDismissBanner() {
    handleReset();
  }

  // ============================================================
  // Todo Controller
  // ============================================================
  function addTodo(rawText) {
    const text = rawText.trim();
    if (!text) return;

    state.todos.unshift({
      id: generateId(),
      text,
      completed: false,
      createdAt: Date.now(),
    });

    // If user is currently viewing only completed items, switch to 'all' so the new item is visible
    if (state.filter === "completed") {
      state.filter = "all";
    }

    saveState();
    renderTodos();
  }

  function toggleTodo(id) {
    const item = state.todos.find((t) => t.id === id);
    if (!item) return;

    item.completed = !item.completed;
    saveState();
    renderTodos();
  }

  function deleteTodo(id) {
    state.todos = state.todos.filter((t) => t.id !== id);
    if (editingTodoId === id) {
      editingTodoId = null;
    }
    saveState();
    renderTodos();
  }

  function startEditTodo(id) {
    if (!state.todos.some((t) => t.id === id)) return;
    editingTodoId = id;
    renderTodos();

    const input = dom.todoList.querySelector(".todo-edit-input");
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  function commitEditTodo(id, rawText) {
    if (editingTodoId !== id) return;
    const trimmed = rawText.trim();
    const item = state.todos.find((t) => t.id === id);
    if (item && trimmed) {
      item.text = trimmed;
    }
    editingTodoId = null;
    saveState();
    renderTodos();
  }

  function cancelEditTodo() {
    if (editingTodoId === null) return;
    editingTodoId = null;
    renderTodos();
  }

  function setFilter(nextFilter) {
    if (!["all", "active", "completed"].includes(nextFilter)) return;
    if (state.filter === nextFilter) return;

    state.filter = nextFilter;
    editingTodoId = null;
    saveState();
    renderTodos();
  }

  function clearCompletedTodos() {
    const hadCompleted = state.todos.some((t) => t.completed);
    if (!hadCompleted) return;

    state.todos = state.todos.filter((t) => !t.completed);
    editingTodoId = null;
    saveState();
    renderTodos();
  }

  // ============================================================
  // Preference Controls (Theme & Sound)
  // ============================================================
  function toggleTheme() {
    state.theme = state.theme === "dark" ? "light" : "dark";
    saveState();
    renderPreferences();
  }

  function toggleSound() {
    state.soundEnabled = !state.soundEnabled;
    if (state.soundEnabled) {
      SoundEngine.unlock();
    }
    saveState();
    renderPreferences();
  }

  // ============================================================
  // Renderers
  // ============================================================
  function renderPreferences() {
    dom.root.dataset.theme = state.theme;
    dom.themeToggleBtn.title = state.theme === "dark" ? "切换浅色模式" : "切换深色模式";

    dom.soundToggleBtn.setAttribute("aria-pressed", String(state.soundEnabled));
    dom.soundToggleBtn.title = state.soundEnabled ? "提示音：已开启" : "提示音：已静音";
  }

  function renderTimer() {
    const { mode, status, remainingMs } = state.timer;
    const totalMs = DURATIONS[mode];
    const formatted = formatTime(remainingMs);

    // Sync theme accent mode
    dom.root.dataset.mode = mode;

    // Mode tabs
    dom.modeTabs.forEach((tab) => {
      const isActive = tab.dataset.mode === mode;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
    });

    // Digits & Ring Progress
    dom.timerDisplay.textContent = formatted;
    const ratio = totalMs > 0 ? Math.min(Math.max(remainingMs / totalMs, 0), 1) : 0;
    const offset = RING_CIRCUMFERENCE * (1 - ratio);
    dom.progressRing.style.strokeDashoffset = String(offset);

    // Status label
    const statusMap = {
      focus: {
        idle: "准备专注",
        running: "专注进行中",
        paused: "已暂停",
        completed: "本轮专注完成",
      },
      break: {
        idle: "准备短休息",
        running: "放松休息中",
        paused: "休息已暂停",
        completed: "休息结束",
      },
    };
    dom.timerStatusLabel.textContent = statusMap[mode][status];

    // Primary Action Button
    const isRunning = status === "running";
    dom.startPauseBtn.classList.toggle("is-running", isRunning);
    if (isRunning) {
      dom.startPauseLabel.textContent = "暂停";
    } else if (status === "paused") {
      dom.startPauseLabel.textContent = "继续";
    } else if (status === "completed") {
      dom.startPauseLabel.textContent = mode === "focus" ? "再来一轮" : "重新休息";
    } else {
      dom.startPauseLabel.textContent = mode === "focus" ? "开始专注" : "开始休息";
    }

    // Completion Banner
    if (status === "completed") {
      dom.completionBanner.hidden = false;
      if (mode === "focus") {
        dom.completionMessage.textContent = "本轮专注已完成，休息一下吧";
        dom.nextPhaseBtn.textContent = "开始 5 分钟休息";
      } else {
        dom.completionMessage.textContent = "短休息结束，准备下一轮专注";
        dom.nextPhaseBtn.textContent = "开始 25 分钟专注";
      }
    } else {
      dom.completionBanner.hidden = true;
    }

    // Document Title
    if (status === "running") {
      document.title = `${formatted} · ${mode === "focus" ? "专注中" : "休息中"}`;
    } else if (status === "paused") {
      document.title = `${formatted} · 已暂停`;
    } else if (status === "completed") {
      document.title = mode === "focus" ? "⏰ 专注完成！· Focus" : "⏰ 休息结束！· Focus";
    } else {
      document.title = DEFAULT_TITLE;
    }

    // Daily Completed Pomodoros
    const count = state.stats.completedPomodoros;
    dom.pomoCount.textContent = `${count} 个`;
    dom.pomoDots.innerHTML = "";
    const dotsToRender = Math.min(count, MAX_VISIBLE_DOTS);
    for (let i = 0; i < dotsToRender; i += 1) {
      const dot = document.createElement("span");
      dot.className = "pomo-dot";
      dom.pomoDots.appendChild(dot);
    }
  }

  function createSvgIcon(pathMarkup) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = pathMarkup;
    return svg;
  }

  function renderTodos() {
    const activeCount = state.todos.filter((t) => !t.completed).length;
    const completedCount = state.todos.length - activeCount;

    dom.todoSummary.textContent = `${activeCount} 项未完成`;

    dom.filterTabs.forEach((tab) => {
      const isActive = tab.dataset.filter === state.filter;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
    });

    dom.clearCompletedBtn.hidden = completedCount === 0;

    const visibleTodos = state.todos.filter((item) => {
      if (state.filter === "active") return !item.completed;
      if (state.filter === "completed") return item.completed;
      return true;
    });

    dom.todoList.innerHTML = "";

    if (visibleTodos.length === 0) {
      dom.todoEmpty.hidden = false;
      if (state.todos.length === 0) {
        dom.todoEmptyText.textContent = "还没有待办事项";
        dom.todoEmptyHint.textContent = "写下今天最重要的一件事，开始专注吧";
      } else if (state.filter === "active") {
        dom.todoEmptyText.textContent = "所有待办都已完成";
        dom.todoEmptyHint.textContent = "做得很棒，可以休息一下或添加新任务";
      } else {
        dom.todoEmptyText.textContent = "暂无已完成的待办";
        dom.todoEmptyHint.textContent = "勾选完成任务后，它们会显示在这里";
      }
      return;
    }

    dom.todoEmpty.hidden = true;
    const fragment = document.createDocumentFragment();

    visibleTodos.forEach((todo) => {
      const isEditing = editingTodoId === todo.id;
      const li = document.createElement("li");
      li.className = "todo-item";
      if (todo.completed) li.classList.add("is-completed");
      if (isEditing) li.classList.add("is-editing");
      li.dataset.id = todo.id;

      // Checkbox toggle button
      const checkBtn = document.createElement("button");
      checkBtn.type = "button";
      checkBtn.className = "todo-check";
      checkBtn.setAttribute("aria-label", todo.completed ? "标记为未完成" : "标记为已完成");
      checkBtn.setAttribute("aria-pressed", String(todo.completed));
      checkBtn.appendChild(createSvgIcon('<polyline points="20 6 9 17 4 12"></polyline>'));
      checkBtn.addEventListener("click", () => toggleTodo(todo.id));
      li.appendChild(checkBtn);

      if (isEditing) {
        const editInput = document.createElement("input");
        editInput.type = "text";
        editInput.className = "todo-edit-input";
        editInput.value = todo.text;
        editInput.maxLength = 160;
        editInput.setAttribute("aria-label", "编辑待办内容");

        let cancelled = false;
        editInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitEditTodo(todo.id, editInput.value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelled = true;
            cancelEditTodo();
          }
        });

        editInput.addEventListener("blur", () => {
          if (!cancelled) {
            commitEditTodo(todo.id, editInput.value);
          }
        });

        li.appendChild(editInput);
      } else {
        const textSpan = document.createElement("span");
        textSpan.className = "todo-text";
        textSpan.textContent = todo.text;
        textSpan.title = "双击编辑";
        textSpan.addEventListener("dblclick", () => startEditTodo(todo.id));
        li.appendChild(textSpan);

        const actions = document.createElement("div");
        actions.className = "todo-item-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "todo-action-btn";
        editBtn.setAttribute("aria-label", "编辑待办");
        editBtn.title = "编辑";
        editBtn.appendChild(
          createSvgIcon(
            '<path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"></path>'
          )
        );
        editBtn.addEventListener("click", () => startEditTodo(todo.id));
        actions.appendChild(editBtn);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "todo-action-btn is-delete";
        delBtn.setAttribute("aria-label", "删除待办");
        delBtn.title = "删除";
        delBtn.appendChild(
          createSvgIcon(
            '<polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>'
          )
        );
        delBtn.addEventListener("click", () => deleteTodo(todo.id));
        actions.appendChild(delBtn);

        li.appendChild(actions);
      }

      fragment.appendChild(li);
    });

    dom.todoList.appendChild(fragment);
  }

  // ============================================================
  // Event Binding & Boot
  // ============================================================
  function bindEvents() {
    dom.themeToggleBtn.addEventListener("click", toggleTheme);
    dom.soundToggleBtn.addEventListener("click", toggleSound);

    dom.modeTabs.forEach((tab) => {
      tab.addEventListener("click", () => handleSwitchMode(tab.dataset.mode));
    });

    dom.startPauseBtn.addEventListener("click", handleStartOrPause);
    dom.resetBtn.addEventListener("click", handleReset);
    dom.nextPhaseBtn.addEventListener("click", handleStartNextPhase);
    dom.dismissBannerBtn.addEventListener("click", handleDismissBanner);

    dom.todoForm.addEventListener("submit", (e) => {
      e.preventDefault();
      addTodo(dom.todoInput.value);
      dom.todoInput.value = "";
      dom.todoInput.focus();
    });

    dom.filterTabs.forEach((tab) => {
      tab.addEventListener("click", () => setFilter(tab.dataset.filter));
    });

    dom.clearCompletedBtn.addEventListener("click", clearCompletedTodos);

    // Sync time accuracy & midnight rollover when returning to the tab
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        const rolled = syncDailyStats(new Date());
        if (state.timer.status === "running") {
          tickTimer();
        } else if (rolled) {
          renderTimer();
        }
      }
    });

    // Multi-tab sync if opened in more than one browser tab
    window.addEventListener("storage", (e) => {
      if (e.key !== STORAGE_KEY) return;
      stopTicker();
      state = loadState();
      hydrateTimerOnLoad();
      renderPreferences();
      renderTimer();
      renderTodos();
    });
  }

  function init() {
    dom.progressRing.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    dom.progressRing.style.strokeDashoffset = "0";

    bindEvents();
    hydrateTimerOnLoad();
    renderPreferences();
    renderTimer();
    renderTodos();
  }

  init();
})();
