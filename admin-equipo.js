(() => {
  const get = id => document.getElementById(id);
  const calculatorButton = get('mc-calculator-open');
  const teamButton = get('mc-team-open');
  const dialog = get('mc-calculator');
  const frameHost = get('mc-calculator-content');
  const calculatorStatus = get('mc-calculator-status');
  const form = get('mc-team-form');
  const list = get('mc-team-list');
  const teamStatus = get('mc-team-status');
  const roles = { owner: 'Administrador principal', support: 'Soporte', editor: 'Editor' };
  const filePath = '/storage/v1/object/authenticated/preliquidacion-privada/calculadora-preliquidacion.html';
  const auth = () => window.__MC_AUTH_CLIENT__;
  let frame, documentUrl, request, initialized = false, teamBusy = false;

  async function ownerSession() {
    const { data, error } = await auth().auth.getSession();
    if (error || !data.session) throw Error('La sesión terminó. Vuelve a ingresar.');
    const result = await auth().rpc('preliquidation_owner_access');
    if (result.error || result.data !== true) throw Error('Acceso reservado al administrador principal.');
    return data.session;
  }

  function cleanCalculator() {
    request?.abort();
    request = null;
    frame?.remove();
    frame = null;
    if (documentUrl) URL.revokeObjectURL(documentUrl);
    documentUrl = null;
  }

  function embed(html, session, config) {
    const parameters = JSON.stringify({
      origin: location.origin,
      url: config.url,
      publishableKey: config.anonKey,
      user: { id: session.user.id, email: session.user.email }
    }).replace(/</g, '\\u003c');
    const setup = `<script>
      const host = ${parameters};
      window.MP_PRELIQ_HOST = {
        url: host.url, publishableKey: host.publishableKey, user: host.user,
        getAccessToken() {
          return new Promise(resolve => {
            const { port1, port2 } = new MessageChannel();
            const timer = setTimeout(() => done(null), 6000);
            function done(token) { clearTimeout(timer); port1.close(); resolve(token); }
            port1.onmessage = event => done(event.data);
            parent.postMessage({ type: 'mc:calculator-token' }, host.origin, [port2]);
          });
        },
        signOut() { parent.postMessage({ type: 'mc:calculator-logout' }, host.origin); }
      };
      document.addEventListener('click', event => {
        const link = event.target.closest?.('a[href^="#"]');
        if (!link || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const target = document.getElementById(link.getAttribute('href').slice(1));
        if (target) { event.preventDefault(); target.scrollIntoView(); }
      });
    <\/script>`;
    const embedded = html.replace(/<head\b[^>]*>/i, tag => tag + setup);
    if (embedded === html) throw Error('El archivo de la calculadora no se pudo abrir.');
    frame = document.createElement('iframe');
    frame.title = 'Calculadora preliquidación de Megacubiertas';
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox');
    frame.referrerPolicy = 'no-referrer';
    documentUrl = URL.createObjectURL(new Blob([embedded], { type: 'text/html' }));
    frame.src = documentUrl;
    frameHost.append(frame);
  }

  async function openCalculator() {
    cleanCalculator();
    const pending = new AbortController();
    request = pending;
    dialog.showModal();
    calculatorStatus.textContent = 'Abriendo calculadora…';
    try {
      const session = await ownerSession();
      const config = window.MC_SUPABASE_CONFIG;
      const result = await fetch(new URL(filePath, config.url), {
        cache: 'no-store',
        headers: { apikey: config.anonKey, Authorization: 'Bearer ' + session.access_token },
        signal: pending.signal
      });
      if (!result.ok) throw Error('La calculadora privada no está disponible.');
      const html = await result.text();
      if (!/^\s*<!doctype html>/i.test(html)) throw Error('Archivo privado inválido.');
      if (request !== pending || !dialog.open) return;
      embed(html, session, config);
      calculatorStatus.textContent = '';
    } catch (error) {
      if (request === pending && dialog.open) calculatorStatus.textContent = error.message;
    }
  }

  dialog.addEventListener('close', () => {
    if (!dialog.open) cleanCalculator();
  });
  get('mc-calculator-close').onclick = () => dialog.close();
  window.addEventListener('message', async event => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== 'null') return;
    if (event.data?.type === 'mc:calculator-logout') return void window.doLogout();
    if (event.data?.type !== 'mc:calculator-token' || !event.ports[0]) return;
    const port = event.ports[0];
    try {
      const session = await ownerSession();
      port.postMessage(frame && event.source === frame.contentWindow ? session.access_token : null);
    } catch {
      port.postMessage(null);
      cleanCalculator();
      calculatorStatus.textContent = 'La sesión terminó. Vuelve a ingresar para abrir la calculadora.';
    } finally { port.close(); }
  });

  async function team(action, values = {}) {
    const { data, error } = await auth().functions.invoke('mc-team', { body: { action, ...values } });
    if (error) {
      const detail = await error.context?.json?.().catch(() => null);
      throw Error(detail?.error || 'No se pudo acceder a la gestión de usuarios.');
    }
    return data;
  }

  async function updateTeam() {
    const { users } = await team('list');
    const items = users.map(user => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      const name = document.createElement('strong');
      const details = document.createElement('small');
      name.textContent = user.name || user.email;
      details.textContent = [user.email, roles[user.role], user.active ? 'Activo' : 'Suspendido'].join(' · ');
      label.append(name, details);
      row.append(label);
      if (user.role === 'editor') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-add';
        button.textContent = user.active ? 'Suspender' : 'Reactivar';
        button.setAttribute('aria-label', button.textContent + ' ' + user.email);
        button.onclick = () => withTeamBusy(async () => {
          await team('set-active', { id: user.id, active: !user.active });
          teamStatus.textContent = user.active ? 'Acceso suspendido.' : 'Acceso reactivado.';
          await updateTeam();
        });
        row.append(button);
      }
      return row;
    });
    list.replaceChildren(...items);
  }

  async function withTeamBusy(operation) {
    if (teamBusy) return;
    teamBusy = true;
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    teamStatus.textContent = 'Procesando…';
    try { await operation(); }
    catch (error) { teamStatus.textContent = error.message; }
    finally { submit.disabled = false; teamBusy = false; }
  }

  form.onsubmit = event => {
    event.preventDefault();
    void withTeamBusy(async () => {
      await team('create', Object.fromEntries(new FormData(form)));
      form.reset();
      teamStatus.textContent = 'Usuario creado. Ya puede entrar con su correo y contraseña inicial.';
      await updateTeam();
    });
  };

  function init() {
    if (initialized || window.__MC_STAFF_ROLE__ !== 'owner') return;
    initialized = true;
    calculatorButton.hidden = teamButton.hidden = false;
    calculatorButton.onclick = openCalculator;
    teamButton.addEventListener('click', () => void withTeamBusy(async () => {
      await updateTeam();
      teamStatus.textContent = '';
    }));
    auth().auth.onAuthStateChange(event => {
      if (event !== 'SIGNED_OUT') return;
      calculatorButton.hidden = teamButton.hidden = true;
      cleanCalculator();
      if (dialog.open) dialog.close();
    });
  }
  window.addEventListener('mc-auth-ready', init);
  init();
})();
