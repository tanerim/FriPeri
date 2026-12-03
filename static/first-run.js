(() => {
  const password = document.getElementById('admin_password');
  const confirmation = document.getElementById('password_confirmation');
  const warning = document.getElementById('password-mismatch');
  const requiredWarning = document.getElementById('password-required');
  const passwordDescription = password.getAttribute('aria-describedby');
  const passwordInvalid = password.getAttribute('aria-invalid');
  let passwordTouched = false;
  const checkRequiredPassword = () => {
    const missing = passwordTouched && password.value === '';
    requiredWarning.hidden = !missing;
    password.setAttribute('aria-describedby', missing
      ? `${passwordDescription} password-required` : passwordDescription);
    if (missing) password.setAttribute('aria-invalid', 'true');
    else if (passwordInvalid !== null) password.setAttribute('aria-invalid', passwordInvalid);
    else password.removeAttribute('aria-invalid');
  };
  const check = () => {
    checkRequiredPassword();
    const mismatch = password.value !== '' && confirmation.value !== '' && password.value !== confirmation.value;
    warning.hidden = !mismatch;
    confirmation.setCustomValidity(mismatch ? 'Enter the same password in both fields.' : '');
  };
  password.addEventListener('input', check);
  confirmation.addEventListener('input', check);
  ['blur', 'invalid'].forEach(event => {
    password.addEventListener(event, () => {
      passwordTouched = true;
      check();
    });
  });
  document.querySelectorAll('[data-password]').forEach(button => {
    button.hidden = false;
    const input = document.getElementById(button.dataset.password);
    const label = document.querySelector(`label[for="${input.id}"]`).textContent.toLowerCase();
    button.addEventListener('click', () => {
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.textContent = visible ? 'Hide' : 'Show';
      button.setAttribute('aria-pressed', String(visible));
      button.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} ${label}`);
    });
  });

  const steps = [...document.querySelectorAll('[data-setup-step]')];
  const form = document.getElementById('setup-form');
  const back = document.getElementById('setup-back');
  const next = document.getElementById('setup-next');
  const submit = form.querySelector('[type="submit"]');
  const storage = document.getElementById('storage-checks');
  const status = document.getElementById('storage-status');
  const recheck = document.getElementById('storage-recheck');
  const commands = document.createElement('div');
  commands.className = 'storage-commands';
  const commandText = document.createElement('pre');
  const copy = document.createElement('button');
  copy.type = 'button'; copy.className = 'setup-secondary'; copy.textContent = 'Copy setup commands';
  commands.append(commandText, copy);
  storage.after(commands);
  function refreshCommands() {
    const blocks = [...storage.querySelectorAll('pre')];
    commandText.textContent = storage.dataset.commands || blocks.map(node => node.textContent).filter(Boolean).join(String.fromCharCode(10,10));
    commandText.textContent = commandText.textContent.replaceAll(String.fromCharCode(92)+'n'+'sudo', String.fromCharCode(10)+'sudo');
    blocks.forEach(node => node.hidden = true);
    commands.hidden = !commandText.textContent;
    for (const row of storage.querySelectorAll('.storage-check')) {
      row.classList.toggle('storage-failed', !!row.querySelector('.error'));
    }
  }
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(commandText.textContent); status.textContent = 'Commands copied.'; }
    catch { const range = document.createRange(); range.selectNodeContents(commandText); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); status.textContent = 'Commands selected. Press Ctrl+C to copy.'; }
  });
  refreshCommands();
  let current = 0;
  function show(index) {
    current = index;
    steps.forEach((section,i) => section.hidden = i !== index);
    document.querySelectorAll('[data-step-link]').forEach(link => {
      if (Number(link.dataset.stepLink) === index) link.setAttribute('aria-current','step');
      else link.removeAttribute('aria-current');
    });
    back.hidden = index === 0;
    next.hidden = index === steps.length - 1;
    submit.hidden = index !== steps.length - 1;
    next.disabled = index === 1 && storage.dataset.ready !== 'yes';
    if (index === 4) {
      const review = document.getElementById('setup-review');
      review.replaceChildren();
      for (const [label,id] of [['Site name','site_name'],['Description','site_description'],['Additional language','secondary-language'],['Administrator','admin_username']]) {
        const field = document.getElementById(id);
        const p = document.createElement('p');
        p.textContent = label + ': ' + (field.selectedOptions ? field.selectedOptions[0].textContent : field.value);
        review.append(p);
      }
    }
    steps[index].scrollIntoView({block:'start'});
  }
  function validStep() {
    if (current === 1 && storage.dataset.ready !== 'yes') return false;
    for (const input of steps[current].querySelectorAll('input,textarea,select')) {
      if (!input.reportValidity()) return false;
    }
    return true;
  }
  back.addEventListener('click', () => show(current - 1));
  next.addEventListener('click', () => { if (validStep()) show(current + 1); });
  document.querySelectorAll('[data-step-link]').forEach(link => link.addEventListener('click', event => {
    event.preventDefault();
    const target = Number(link.dataset.stepLink);
    if (target <= current || (target === current + 1 && validStep())) show(target);
  }));
  recheck.addEventListener('click', async () => {
    recheck.disabled = true;
    status.textContent = 'Checking storage…';
    try {
      const data = new FormData();
      data.set('setup_token', form.elements.setup_token.value);
      const response = await fetch('/first-run/storage', {method:'POST',body:data});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Storage check failed');
      storage.replaceChildren();
      for (const item of result.checks) {
        const row = document.createElement('div');
        row.className = 'storage-check';
        for (const [tag,value,cls] of [['strong',item.label + ' — ' + (item.ok?'Ready':'Action required'),''],['p',item.path,'help'],['p',item.error,'error'],['pre',item.command,'']]) {
          if (!value) continue;
          const node = document.createElement(tag); node.textContent=value; node.className=cls; row.append(node);
        }
        storage.append(row);
      }
      storage.dataset.commands = result.commands || '';
      refreshCommands();
      storage.dataset.ready = result.checks.every(item=>item.ok) ? 'yes' : 'no';
      status.textContent = storage.dataset.ready === 'yes' ? 'All storage checks passed.' : 'Some directories need attention.';
    } catch(error) {
      storage.dataset.ready = 'no';
      status.textContent = error.message;
    } finally {
      recheck.disabled = false;
      next.disabled = current === 1 && storage.dataset.ready !== 'yes';
    }
  });
  form.addEventListener('invalid', event => {
    const index = steps.findIndex(section=>section.contains(event.target));
    if (index >= 0 && index !== current) show(index);
  }, true);
  const firstError = steps.findIndex(section=>section.querySelector('[aria-invalid="true"]'));
  show(storage.dataset.ready !== 'yes' ? 1 : firstError >= 0 ? firstError : 0);
  document.querySelector('.error-summary')?.focus();
  form.addEventListener('submit', event => {
    if (current !== 4 || storage.dataset.ready !== 'yes') { event.preventDefault(); if (validStep() && current < 4) show(current+1); return; }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    button.textContent = 'Creating your website…';
    form.setAttribute('aria-busy', 'true');
  });
  window.addEventListener('pageshow', () => {
    const button = form.querySelector('[type="submit"]');
    button.disabled = false;
    button.textContent = 'Create my website →';
    form.removeAttribute('aria-busy');
    check();
  });
})();
