(() => {
  const search = document.getElementById('docs-search');
  const groups = [...document.querySelectorAll('.docs-nav-group')];
  const empty = document.getElementById('docs-no-results');
  search?.addEventListener('input', () => {
    const query = search.value.trim().toLocaleLowerCase();
    let count = 0;
    groups.forEach(group => {
      let matches = 0;
      group.querySelectorAll('.docs-nav-link').forEach(link => {
        const found = !query || (link.textContent + ' ' + group.querySelector('h2').textContent).toLocaleLowerCase().includes(query);
        link.hidden = !found;
        if (found) matches++;
      });
      group.hidden = matches === 0;
      count += matches;
    });
    if (empty) empty.hidden = count !== 0;
  });
  const article = document.querySelector('.docs-workspace .documentation-prose');
  if (!article) return;
  // Keep code literal and copy from textContent, not rendered HTML.
  article.querySelectorAll('pre').forEach(pre => {
    let wrapper = pre.closest('.docs-code');
    if (!wrapper) {
      wrapper = document.createElement('div');
      wrapper.className = 'docs-code';
      pre.before(wrapper);
      wrapper.append(pre);
    }
    if (wrapper.querySelector('.docs-code-toolbar')) return;
    const toolbar = document.createElement('div');
    toolbar.className = 'docs-code-toolbar';
    const label = document.createElement('span');
    const langClass = [...(pre.querySelector('code')?.classList || [])].find(c => c.startsWith('language-'));
    label.textContent = (wrapper.dataset.language || (langClass ? langClass.slice(9) : 'text')).toUpperCase();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'docs-copy';
    button.textContent = 'Copy code';
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent);
        button.textContent = 'Copied';
        setTimeout(() => { button.textContent = 'Copy code'; }, 1800);
      } catch {
        button.textContent = 'Select code manually';
      }
    });
    toolbar.append(label, button);
    wrapper.prepend(toolbar);
  });
  article.querySelectorAll('table').forEach(table => {
    const wrap = document.createElement('div');
    wrap.className = 'docs-table-wrap';
    table.before(wrap);
    wrap.append(table);
  });
  const toc = document.getElementById('docs-toc');
  const links = document.getElementById('docs-toc-links');
  if (toc && links) {
    article.querySelectorAll('h2[id], h3[id]').forEach(heading => {
      const a = document.createElement('a');
      a.href = '#' + encodeURIComponent(heading.id);
      a.dataset.level = heading.tagName.slice(1);
      a.textContent = heading.textContent;
      links.append(a);
    });
    toc.hidden = !links.children.length;
  }
})();
