/* 會員登入（Supabase Auth）：Email＋密碼註冊、登入、忘記密碼、信件連結回站處理、帳號選單。
 *
 * 啟用：建立 Supabase 專案後，在下方 CONFIG 填入專案網址與 anon（或 publishable）key。
 *   這把 key 設計上可以公開，資料能不能讀由資料庫的 RLS 決定；service_role／secret key 絕對不可放進前端或 repo。
 * 尚未設定時登入按鈕不顯示；網址加上 ?auth=preview 可預覽整套介面（不連線、不建立帳號、不寄信）。
 * 會員方案（訂閱到期日）在第 2 段改為讀取資料庫，目前一律顯示「尚未訂閱」。
 */
"use strict";
(() => {
  const CONFIG = {
    url: "", // 例：https://abcdefghijklmnop.supabase.co
    key: "", // anon 或 publishable key
    sdk: "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js",
    sdkIntegrity: "sha384-uteMfOloLDGt042uDz+xHGF3ym63/WQ6rFq7murQRG8Ih7QrXGEGNtWd8688sb4O",
    passwordMin: 8, // 需與 Supabase 後台 Authentication → Password 的設定一致
    resendCooldown: 60, // 秒；Supabase 預設同一信箱 60 秒內只能寄一次
  };
  const enabled = Boolean(CONFIG.url && CONFIG.key);
  const preview = !enabled && new URLSearchParams(location.search).get("auth") === "preview";
  if (!enabled && !preview) return;

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const dialog = $("#auth");
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const RULES = [
    ["len", `至少 ${CONFIG.passwordMin} 個字元`, (p) => p.length >= CONFIG.passwordMin],
    ["alpha", "包含英文字母", (p) => /[A-Za-z]/.test(p)],
    ["digit", "包含數字", (p) => /\d/.test(p)],
  ];
  const MESSAGES = {
    invalid_credentials: "Email 或密碼錯誤。",
    email_not_confirmed: "這個 Email 還沒完成驗證，請到信箱點驗證連結。",
    user_already_exists: "這個 Email 已經註冊過，請直接登入；忘記密碼可以重設。",
    weak_password: `密碼強度不足：至少 ${CONFIG.passwordMin} 個字元，需同時包含英文字母與數字。`,
    same_password: "新密碼不能和目前的密碼相同。",
    over_email_send_rate_limit: "寄信太頻繁，請稍候 1 分鐘再試。",
    over_request_rate_limit: "操作太頻繁，請稍候再試。",
    otp_expired: "連結已失效或已經使用過，請重新寄送。",
    signup_disabled: "目前暫停開放註冊。",
    email_address_invalid: "這個 Email 無法使用，請換一個信箱。",
    session_missing: "重設連結已失效，請回到「忘記密碼」重新寄送。",
    network: "連線失敗，請檢查網路後再試。",
    sdk_failed: "會員系統載入失敗，請重新整理頁面再試。",
  };
  MESSAGES.email_exists = MESSAGES.user_already_exists;

  function message(error) {
    const code = error.code || error.error_code;
    if (code && MESSAGES[code]) return MESSAGES[code];
    if (error.name === "AuthSessionMissingError" || code === "session_not_found") return MESSAGES.session_missing;
    if (error.name === "AuthRetryableFetchError" || error instanceof TypeError) return MESSAGES.network;
    if (error.status === 429) return MESSAGES.over_request_rate_limit;
    const m = String(error.message || "");
    if (/invalid login credentials/i.test(m)) return MESSAGES.invalid_credentials;
    if (/email not confirmed/i.test(m)) return MESSAGES.email_not_confirmed;
    if (/already registered/i.test(m)) return MESSAGES.user_already_exists;
    return `發生錯誤，請稍後再試（${m || code || "未知錯誤"}）。`;
  }
  const notConfirmed = (error) => error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message || "");

  /* ---------- 後端：Supabase 或預覽 ---------- */
  function loadSdk() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = CONFIG.sdk;
      s.integrity = CONFIG.sdkIntegrity; // 檔案內容被竄改時瀏覽器會拒絕執行
      s.crossOrigin = "anonymous";
      s.onload = () => (window.supabase && window.supabase.createClient ? resolve() : reject(new Error("SDK 內容不符")));
      s.onerror = () => reject(new Error("SDK 載入失敗"));
      document.head.append(s);
    });
  }

  async function supabaseBackend() {
    await loadSdk();
    const client = window.supabase.createClient(CONFIG.url, CONFIG.key, {
      auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    const redirectTo = location.origin + location.pathname; // 需加進 Supabase 的 Redirect URLs
    return {
      client,
      onChange(fn) {
        // 官方提醒：這個回呼裡不可再 await 其他 Supabase 呼叫，否則會卡住；這裡只更新畫面
        client.auth.onAuthStateChange((event, session) => fn(event, session ? session.user : null));
      },
      async currentUser() {
        const { data } = await client.auth.getSession();
        return data.session ? data.session.user : null;
      },
      signIn: (email, password) => client.auth.signInWithPassword({ email, password }),
      async signUp(email, password) {
        const r = await client.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
        // 已註冊的 Email：Supabase 為了不洩漏帳號是否存在，會回傳一個沒有 identities 的使用者而不是錯誤
        const u = r.data && r.data.user;
        if (!r.error && u && Array.isArray(u.identities) && u.identities.length === 0) return { data: null, error: { code: "user_already_exists" } };
        return r;
      },
      forgot: (email) => client.auth.resetPasswordForEmail(email, { redirectTo }),
      resend: (email) => client.auth.resend({ type: "signup", email, options: { emailRedirectTo: redirectTo } }),
      updatePassword: (password) => client.auth.updateUser({ password }),
      signOut: () => client.auth.signOut(),
    };
  }

  // 預覽：模擬網路延遲與成功回應，用來檢查畫面與流程；不送出任何資料
  function previewBackend() {
    let listener = () => {};
    const later = (value = {}) => new Promise((r) => setTimeout(() => r(value), 600));
    return {
      preview: true,
      onChange(fn) { listener = fn; },
      currentUser: async () => null,
      async signIn(email) { await later(); listener("SIGNED_IN", { email }); return {}; },
      signUp: () => later({ data: { session: null } }),
      forgot: () => later(),
      resend: () => later(),
      updatePassword: () => later(),
      async signOut() { await later(); listener("SIGNED_OUT", null); return {}; },
    };
  }

  function failedBackend() {
    const fail = async () => ({ error: { code: "sdk_failed" } });
    return { onChange() {}, currentUser: async () => null, signIn: fail, signUp: fail, forgot: fail, resend: fail, updatePassword: fail, signOut: fail };
  }

  /* ---------- 對話框 ---------- */
  let backend = null, user = null, mode = "signin", sent = { kind: "signup", email: "" }, cooldown = null;

  function view(name = mode) {
    return $(`[data-view="${name}"]`, dialog);
  }

  function setError(input, text) {
    const err = $(`#${input.id}-err`);
    input.setAttribute("aria-invalid", text ? "true" : "false");
    if (err) {
      err.textContent = text || "";
      err.hidden = !text;
    }
  }

  function showMsg(root, text, kind = "err", action = null) {
    const box = $(".auth-msg", root);
    box.className = `auth-msg ${kind}`;
    box.textContent = text || "";
    if (action) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "link-btn";
      b.textContent = action.label;
      b.addEventListener("click", action.run);
      box.append(" ", b);
    }
    box.hidden = !text;
  }

  function setMode(next, focus = true) {
    const carry = (($('input[type="email"]', view()) || {}).value || sent.email || "").trim();
    mode = next;
    for (const v of $$("[data-view]", dialog)) v.hidden = v.dataset.view !== next;
    const tabs = $("#auth-tabs");
    tabs.hidden = next !== "signin" && next !== "signup";
    for (const b of $$("[data-tab]", tabs)) b.setAttribute("aria-pressed", String(b.dataset.tab === next));
    const v = view();
    for (const input of $$("input[id]", v)) setError(input, "");
    showMsg(v, "");
    // 各畫面的 Email 保持一致：沿用剛輸入或剛寄信的那一個
    const email = $('input[type="email"]', v);
    if (email && carry) email.value = carry;
    if (focus && dialog.open) {
      const target = $$("input", v).find((i) => i.type !== "checkbox" && !i.value) || $(".btn-primary, .btn-ghost", v);
      if (target) target.focus();
    }
  }

  function open(next = "signin") {
    if (!dialog.open) dialog.showModal();
    setMode(next);
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  async function busy(form, run) {
    const btn = $('button[type="submit"]', form);
    const label = btn.textContent;
    btn.disabled = true;
    form.setAttribute("aria-busy", "true");
    btn.innerHTML = `<span class="spin" aria-hidden="true"></span>${btn.dataset.busy || "處理中…"}`;
    try {
      return (await run()) || {};
    } catch (e) {
      return { error: e };
    } finally {
      btn.disabled = false;
      form.removeAttribute("aria-busy");
      btn.textContent = label;
    }
  }

  function startCooldown() {
    const btn = $("#sent-resend");
    let left = CONFIG.resendCooldown;
    clearInterval(cooldown);
    const tick = () => {
      btn.disabled = left > 0;
      btn.textContent = left > 0 ? `重新寄送（${left} 秒）` : "重新寄送";
      if (left-- <= 0) clearInterval(cooldown);
    };
    tick();
    cooldown = setInterval(tick, 1000);
  }

  function showSent(kind, email) {
    sent = { kind, email };
    $("#sent-title").textContent = kind === "signup" ? "請到信箱完成驗證" : "請到信箱重設密碼";
    $("#sent-text").textContent = kind === "signup"
      ? `驗證信已寄到 ${email}，點信中的連結就會完成註冊並自動登入。`
      : `如果 ${email} 已經註冊，你會收到一封重設密碼的信，點信中的連結即可設定新密碼。`;
    setMode("sent");
    startCooldown();
  }

  function checkPassword(form, input, confirm) {
    let ok = true;
    const bad = RULES.find(([, , test]) => !test(input.value));
    if (bad) {
      setError(input, `密碼需要${bad[1]}。`);
      ok = false;
    }
    if (input.value && confirm.value !== input.value) {
      setError(confirm, "兩次輸入的密碼不一致。");
      ok = false;
    }
    return ok;
  }

  function checkEmail(input) {
    input.value = input.value.trim();
    if (EMAIL_RE.test(input.value)) return true;
    setError(input, input.value ? "Email 格式不正確。" : "請輸入 Email。");
    return false;
  }

  function focusInvalid(form) {
    const bad = $('[aria-invalid="true"]', form);
    if (bad) bad.focus();
  }

  const handlers = {
    async signin(form) {
      const email = form.elements.email, pw = form.elements.password;
      let ok = checkEmail(email);
      if (!pw.value) {
        setError(pw, "請輸入密碼。");
        ok = false;
      }
      if (!ok) return focusInvalid(form);
      const { error } = await busy(form, () => backend.signIn(email.value, pw.value));
      if (!error) {
        close();
        toast(backend.preview ? "已登入（預覽）" : "登入成功");
        return;
      }
      if (notConfirmed(error)) {
        showMsg(form, message(error), "err", { label: "重寄驗證信", run: () => resendSignup(form, email.value) });
      } else {
        showMsg(form, message(error));
      }
    },
    async signup(form) {
      const { email, password, confirm, terms } = form.elements;
      let ok = checkEmail(email);
      ok = checkPassword(form, password, confirm) && ok;
      if (!terms.checked) {
        setError(terms, "請先閱讀並同意服務條款與隱私權政策。");
        ok = false;
      }
      if (!ok) return focusInvalid(form);
      const { data, error } = await busy(form, () => backend.signUp(email.value, password.value));
      if (error) return showMsg(form, message(error));
      if (data && data.session) {
        // Supabase 關閉「需驗證 Email」時會直接登入
        close();
        toast("註冊完成，已登入");
        return;
      }
      showSent("signup", email.value);
    },
    async forgot(form) {
      const email = form.elements.email;
      if (!checkEmail(email)) return focusInvalid(form);
      const { error } = await busy(form, () => backend.forgot(email.value));
      if (error) return showMsg(form, message(error));
      showSent("recovery", email.value);
    },
    async reset(form) {
      const { password, confirm } = form.elements;
      if (!checkPassword(form, password, confirm)) return focusInvalid(form);
      const { error } = await busy(form, () => backend.updatePassword(password.value));
      if (error) return showMsg(form, message(error));
      close();
      toast("密碼已更新");
    },
  };

  async function resendSignup(form, email) {
    const { error } = await backend.resend(email).catch((e) => ({ error: e }));
    if (error) showMsg(form, message(error));
    else showSent("signup", email);
  }

  /* ---------- 頂部列的登入按鈕與帳號選單 ---------- */
  const loginBtn = $("#login-btn"), acct = $("#acct"), acctBtn = $("#acct-btn"), menu = $("#acct-menu");

  function closeMenu() {
    menu.hidden = true;
    acctBtn.setAttribute("aria-expanded", "false");
  }

  function renderUser(u) {
    user = u;
    loginBtn.hidden = Boolean(u);
    acct.hidden = !u;
    if (!u) return closeMenu();
    const email = u.email || "";
    for (const el of $$(".acct-av")) el.textContent = (email[0] || "?").toUpperCase();
    $("#acct-email").textContent = email;
    $("#acct-menu-email").textContent = email;
    $("#acct-plan").textContent = backend && backend.preview ? "預覽模式・未連線會員系統" : "會員方案：尚未訂閱";
    acctBtn.setAttribute("aria-label", `帳號選單：${email}`);
  }

  // 已登入的人重新整理時，先用瀏覽器存的登入資料顯示頭像，避免按鈕閃一下「登入」
  function storedUser() {
    try {
      const ref = new URL(CONFIG.url).hostname.split(".")[0];
      const s = JSON.parse(localStorage.getItem(`sb-${ref}-auth-token`) || "null");
      return s && s.user ? s.user : null;
    } catch (e) {
      return null;
    }
  }

  let toastTimer;
  function toast(text) {
    const el = $("#toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
  }

  /* ---------- 事件 ---------- */
  loginBtn.addEventListener("click", () => open("signin"));
  $("#auth-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (b && b.dataset.tab !== mode) setMode(b.dataset.tab);
  });
  dialog.addEventListener("click", (e) => {
    const go = e.target.closest("[data-goto]");
    if (go) setMode(go.dataset.goto);
    const eye = e.target.closest(".pw-eye");
    if (eye) {
      const input = eye.previousElementSibling, show = input.type === "password";
      input.type = show ? "text" : "password";
      eye.setAttribute("aria-pressed", String(show));
      eye.setAttribute("aria-label", show ? "隱藏密碼" : "顯示密碼");
    }
  });
  $("[data-auth-close]", dialog).addEventListener("click", close);
  // 點對話框外側關閉；在輸入框按下、拖到外側放開不算
  let downOnBackdrop = false;
  dialog.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === dialog; });
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog && downOnBackdrop) close();
  });
  dialog.addEventListener("close", () => {
    for (const i of $$('input[type="password"], input[data-pw]', dialog)) {
      i.value = "";
      i.type = "password";
    }
    for (const eye of $$(".pw-eye", dialog)) eye.setAttribute("aria-pressed", "false");
    for (const li of $$(".pw-rules li", dialog)) li.classList.remove("ok");
    clearInterval(cooldown);
  });
  dialog.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.getAttribute("aria-busy") === "true") return;
    handlers[form.dataset.view](form);
  });
  dialog.addEventListener("input", (e) => {
    const input = e.target;
    if (input.getAttribute("aria-invalid") === "true") setError(input, "");
    const rules = input.id && $(`#${input.id}-rules`);
    if (rules) for (const [id, , test] of RULES) $(`[data-rule="${id}"]`, rules).classList.toggle("ok", test(input.value));
  });
  $("#sent-resend").addEventListener("click", async () => {
    const v = view("sent"), btn = $("#sent-resend");
    btn.disabled = true;
    const { error } = await (sent.kind === "signup" ? backend.resend(sent.email) : backend.forgot(sent.email)).catch((e) => ({ error: e }));
    showMsg(v, error ? message(error) : "已重新寄出，請查看信箱，也看看垃圾郵件匣。", error ? "err" : "ok");
    if (error) btn.disabled = false;
    else startCooldown();
  });
  acctBtn.addEventListener("click", () => {
    const opening = menu.hidden;
    menu.hidden = !opening;
    acctBtn.setAttribute("aria-expanded", String(opening));
  });
  document.addEventListener("pointerdown", (e) => {
    if (!menu.hidden && !e.target.closest("#acct")) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) {
      closeMenu();
      acctBtn.focus();
    }
  });
  $("#signout").addEventListener("click", async () => {
    closeMenu();
    const { error } = await backend.signOut().catch((e) => ({ error: e }));
    toast(error ? message(error) : "已登出");
  });

  /* ---------- 啟動 ---------- */
  // 信件連結回到網站時網址會帶 type（signup／recovery）或錯誤代碼；先記下，SDK 處理完登入狀態後再清掉
  const params = new URLSearchParams(`${location.hash.slice(1)}&${location.search.slice(1)}`);
  const link = { type: params.get("type"), error: params.get("error_code") || params.get("error"), desc: params.get("error_description") };

  async function init() {
    $("#auth-preview").hidden = !preview;
    renderUser(enabled ? storedUser() : null);
    try {
      backend = enabled ? await supabaseBackend() : previewBackend();
    } catch (e) {
      backend = failedBackend();
    }
    backend.onChange((event, u) => {
      renderUser(u);
      if (event === "PASSWORD_RECOVERY") open("reset");
    });
    renderUser(await backend.currentUser().catch(() => null));
    if (link.error) {
      open("signin");
      showMsg(view(), link.error === "otp_expired" ? MESSAGES.otp_expired : `連結無法使用：${link.desc || link.error}`);
    } else if (link.type === "recovery" && user && mode !== "reset") {
      open("reset");
    } else if (link.type === "signup" && user) {
      toast("Email 驗證完成，歡迎加入！");
    }
    if (link.type || link.error) {
      const keep = new URLSearchParams(location.search);
      for (const k of ["error", "error_code", "error_description", "type"]) keep.delete(k);
      history.replaceState(null, "", location.pathname + (keep.toString() ? `?${keep}` : ""));
    }
  }

  init();
})();
