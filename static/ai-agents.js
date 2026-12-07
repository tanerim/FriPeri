(() => {
  document.querySelectorAll('[data-delete-oauth-client]').forEach(form => {
    form.addEventListener('submit', event => {
      if (!window.confirm('Delete this OAuth client and revoke all its grants? Manual agent tokens and audit history will be retained.')) event.preventDefault();
    });
  });
  const activityDisclosure = document.getElementById("agent-activity-disclosure");
  if (activityDisclosure && (new URLSearchParams(window.location.search).has("activity_page") || window.location.hash === "#agent-activity")) activityDisclosure.open = true;
  const integrationGrid = document.getElementById('agents-integration-grid');
  if (integrationGrid) {
    const toggles = [...integrationGrid.querySelectorAll('.agents-integration-toggle')];
    const panels = [...integrationGrid.querySelectorAll('.agents-integration-content')];
    let expanded = false;
    const sync = () => {
      toggles.forEach(button => button.setAttribute('aria-expanded', String(expanded)));
      panels.forEach(panel => { panel.hidden = !expanded; });
    };
    toggles.forEach(button => button.addEventListener('click', () => { expanded = !expanded; sync(); }));
    sync();
  }
  const user = document.getElementById('agent-user');
  const audit = document.querySelector('#agent-create-form input[value="audit:read"]');
  function updateRole() {
    if (!user || !audit) return;
    const role = user.selectedOptions[0]?.dataset.role;
    audit.disabled = role !== 'admin';
    if (audit.disabled) audit.checked = false;
    for (const scope of ['website:write','design:write','media:read','menu:write']) {
      const input = document.querySelector('#agent-create-form input[value="'+scope+'"]');
      if (!input) continue;
      input.disabled = ['design:write','menu:write'].includes(scope) ? role !== 'admin' : !['admin','editor'].includes(role);
      if (input.disabled) input.checked = false;
    }
  }
  user?.addEventListener('change', updateRole);
  updateRole();
  const copy = document.getElementById('agent-copy-token');
  const secret = document.getElementById('agent-issued-secret');
  const status = document.getElementById('agent-copy-status');
  copy?.addEventListener('click', async () => {
    if (!secret || !status) return;
    try {
      await navigator.clipboard.writeText(secret.value);
      status.textContent = 'Token copied.';
    } catch {
      secret.focus();
      secret.select();
      status.textContent = 'Select and copy the token manually.';
    }
  });
  document.querySelectorAll('[data-delete-token]').forEach(form => {
    form.addEventListener('submit', event => {
      if (!window.confirm('Permanently delete this credential? Its access will end immediately. This cannot be undone. Historical activity records will be retained.')) event.preventDefault();
    });
  });
  document.querySelectorAll('[data-revoke-token]').forEach(form => {
    form.addEventListener('submit', event => {
      if (!window.confirm('Revoke this agent token? Future API requests using it will be rejected.')) event.preventDefault();
    });
  });
})();
