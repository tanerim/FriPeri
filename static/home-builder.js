(() => {
  const config = JSON.parse(document.getElementById('builder-config').textContent);
  const page = config.page || 'home';
  let endpoint = config.endpoint || (page === 'about' ? '/admin/about' : '/admin/custom-home');
  const contentPrefix = page === 'post' ? 'post_' : page === 'page' ? 'page_' : (page === 'about' ? 'about_page_' : 'custom_home_');
  const details = document.getElementById('page-details');
  const metadata = () => details ? JSON.stringify([...new FormData(details)].map(([key,value]) => [key, value instanceof File ? [value.name,value.size,value.name ? value.lastModified : 0] : value])) : '';
  let savedMetadata = metadata();
  const readableLabel = key => String(key).replace(/^option_/,'').replace(/[_-]+/g,' ').replace(/^./,c=>c.toUpperCase());
  const t = key => config.labels[key] && config.labels[key] !== key && config.labels[key] !== 'builder.'+key ? config.labels[key] : readableLabel(key);
  let documents = config.documents, language = config.languages[0].suffix, selected = -1, busy = 0;
  let saved = JSON.stringify(documents), history = [saved], cursor = 0, timer;
  const canvas = document.getElementById('builder-canvas');
  const status = document.getElementById('builder-status');
  const saveButton = document.getElementById('builder-save');
  const saveDraftButton = document.getElementById('builder-save-draft');
  let forcedPostStatus = null;
  const previewButton = document.getElementById('builder-preview');
  const removeDialog = document.getElementById('builder-remove-dialog');
  const collapsedBlocks = new WeakSet();
  // Expand/collapse state belongs to the editor, never to published page data.
  // Rebuilds triggered by unrelated controls must preserve each panel independently.
  const blockPanelOpen = new WeakMap();
  function bindPanelState(block, key, panel, initiallyOpen = false) {
    let state=blockPanelOpen.get(block);
    if(!state){state=new Map();blockPanelOpen.set(block,state);}
    panel.open=state.has(key)?state.get(key):initiallyOpen;
    panel.addEventListener('toggle',()=>{
      // A queued toggle from an element removed during render must not
      // overwrite the state of the new, live panel.
      if(!panel.isConnected)return;
      state.set(key,panel.open);
    });
    return panel;
  }
  let pendingRemoval;
  document.getElementById('builder-cancel-remove').addEventListener('click',()=>removeDialog.close('cancel'));
  document.getElementById('builder-confirm-remove').addEventListener('click',()=>removeDialog.close('remove'));
  removeDialog.addEventListener('close',()=>{
    if (removeDialog.returnValue === 'remove') pendingRemoval?.();
    pendingRemoval=undefined;
  });
  const historyReplace = url => window.history.replaceState(null,'',url);
  const snapshot = () => JSON.stringify(documents);
  const blocks = () => documents[language];
  const blockCount = items => items.reduce((count, block) => count + 1 + blockCount(block.children || []), 0);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (label, action, className = 'builder-tool') => {
    const node = el('button', className, label); node.type = 'button';
    node.addEventListener('click', action); return node;
  };
  async function responseJSON(response) {
    try { return await response.json(); } catch { throw new Error(t('error')); }
  }
  function message(text, error = false) {
    status.className = text ? (error ? 'error' : 'notice') : '';
    status.textContent = text;
  }
  function updateStatus() {
    document.getElementById('builder-dirty').textContent = snapshot() === saved && metadata() === savedMetadata ? t('ready') : t('changed');
    document.getElementById('builder-undo').disabled = cursor === 0;
    document.getElementById('builder-redo').disabled = cursor === history.length - 1;
    saveButton.disabled = previewButton.disabled = busy > 0;
    if (saveDraftButton) saveDraftButton.disabled = busy > 0;
    canvas.inert = busy > 0;
    document.getElementById('builder-add-blocks').inert = busy > 0;
    document.getElementById('builder-section-presets').inert = busy > 0;
    document.getElementById('builder-language').disabled = busy > 0;
    document.getElementById('builder-undo').disabled ||= busy > 0;
    document.getElementById('builder-redo').disabled ||= busy > 0;
    const starterButton=document.getElementById('builder-starter');
    if(starterButton)starterButton.disabled=busy>0;
    updateCollapseAll();
    document.dispatchEvent(new CustomEvent('homepage:builder-busy', {detail: busy > 0}));
  }
  function checkpoint() {
    clearTimeout(timer);
    const value = snapshot();
    if (history[cursor] !== value) {
      history = history.slice(0, cursor + 1); history.push(value);
      if (history.length > 60) history.shift();
      cursor = history.length - 1;
    }
    updateStatus();
  }
  function change() { clearTimeout(timer); timer = setTimeout(checkpoint, 350); updateStatus(); }
  function mutate(action) { checkpoint(); action(); checkpoint(); render(); }
  function field(label, value, onInput, type = 'text') {
    const wrapper = el('label', 'builder-field'); wrapper.append(el('span', '', label));
    const input = el('input'); input.type = type; input.value = value || '';
    input.addEventListener('input', () => { onInput(input.value); change(); });
    wrapper.append(input); return wrapper;
  }
  function select(label, value, options, onChange) {
    const wrapper = el('label', 'builder-select'); wrapper.append(el('span', '', label));
    const input = el('select');
    options.forEach(([key, name]) => { const option = el('option', '', name); option.value = key; input.append(option); });
    input.value = value;
    input.addEventListener('change', () => mutate(() => onChange(input.value)));
    wrapper.append(input); return wrapper;
  }
  function editable(tag, value, label, onInput, rich = false) {
    const node = el(tag, 'builder-editable');
    if (rich) node.innerHTML = value; else node.textContent = value;
    node.contentEditable = 'true'; node.setAttribute('role', 'textbox');
    node.setAttribute('aria-label', label); node.setAttribute('aria-multiline', 'true');
    node.dataset.placeholder = label;
    node.addEventListener('input', () => { onInput(rich ? node.innerHTML : node.textContent); change(); });
    // Filter pasted HTML before inserting it into the live document.
    node.addEventListener('paste', event => {
      event.preventDefault();
      const html = rich && event.clipboardData.getData('text/html');
      document.execCommand(html ? 'insertHTML' : 'insertText', false, html ? cleanRichPaste(html) : event.clipboardData.getData('text/plain'));
    });
    node.addEventListener('drop', event => event.preventDefault());
    return node;
  }
  function editChartData(block){
    const dialog=el('dialog','builder-chart-dialog');dialog.setAttribute('aria-label','Edit chart data');
    const form=el('form');form.addEventListener('submit',e=>e.preventDefault());
    const heading=el('h2','','Edit chart data'),table=el('table'),head=el('thead'),tr=el('tr');
    for(const title of ['Label','Value','Color',''])tr.append(el('th','',title));head.append(tr);table.append(head);
    const tbody=el('tbody');table.append(tbody);
    const palette=['#5144c7','#328e99','#dfab51','#6684c7','#b95180'];
    let entries=block.chart_data.map(r=>({...r}));
    function draw(){
      tbody.replaceChildren();
      entries.forEach((row,i)=>{
        const tr=el('tr');
        for(const [key,type] of [['label','text'],['value','number'],['color','color']]){
          const td=el('td'),input=el('input');input.type=type;input.value=row[key];input.setAttribute('aria-label',key+' '+(i+1));
          if(key==='label')input.maxLength=120;
          if(key==='value'){input.step='any';input.required=true;input.min=block.chart_type==='pie'?'0':'-1000000000000';input.max='1000000000000';}
          input.addEventListener('input',()=>{row[key]=input.value;});td.append(input);tr.append(td);
        }
        const td=el('td'),remove=button('Remove',()=>{entries.splice(i,1);draw();});remove.disabled=entries.length<=1;td.append(remove);tr.append(td);tbody.append(tr);
      });add.disabled=entries.length>=30;
    }
    const add=button('+ Add row',()=>{entries.push({label:'',value:0,color:palette[entries.length%palette.length]});draw();});
    const save=button('Apply data',()=>{
      if(!form.reportValidity())return;
      const next=entries.map(r=>({...r,value:Number(r.value)}));
      if(next.some(r=>!Number.isFinite(r.value)||Math.abs(r.value)>1e12||(block.chart_type==='pie'&&r.value<0)))return;
      dialog.close();mutate(()=>{block.chart_data=next;});
    },'settings-primary');
    const actions=el('div','builder-actions');actions.append(add,button('Cancel',()=>dialog.close()),save);
    form.append(heading,table,actions);dialog.append(form);document.body.append(dialog);draw();
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
  }
  function newBlock(type) {
    const common = {type, tone:'plain', align:'left', width:'normal'};
    return Object.assign(common, {
      section:{width:'wide',children:[],image:'',anchor:'',appearance:{surface:'full',height_mode:'viewport',vertical_align:'center',layout:'stack',content_width:1240}},
      category:{category:config.categories[0]?.slug || '',count:4},
      heading:{text:t('heading_hint'),level:'h2'}, text:{html:'',foreground:''},
      list:{items:[t('item')],ordered:false}, table:{rows:[[t('heading'),t('heading')],[t('item'),t('item')]],caption:'',header:true},
      chart:{chart_type:'column',title:'Chart title',legend:true,show_values:true,x_label:'',y_label:'',chart_data:[{label:'A',value:40,color:'#5144c7'},{label:'B',value:65,color:'#328e99'},{label:'C',value:25,color:'#dfab51'}]},image:{url:'',alt:'',caption:'',link_url:'',link_target:'same_tab'},video:{url:'',alt:'',caption:''},button:{text:t('starter_button'),url:'#',align:'center',appearance:{icon:'none',variant:'plain',hover_effect:'none'}},icon:{icon_name:'star',icon_label:'',appearance:{icon_size:48,background_mode:'none'}},brand_logo:{width:'wide'},icon_button:{text:'Home',url:'#',align:'center',icon_name:'house',appearance:{variant:'solid'}},divider:{line_width:1,line_style:'single',line_color:'#a5b3be',appearance:{padding_top:36,padding_bottom:36}},
      quote:{text:t('quote_hint'),attribution:''},callout:{title:t('callout'),text:t('text_hint'),image_url:'',image_alt:''},
      stats:{items:[{value:'100+',label:t('stat_label')}]},team:{width:'wide',appearance:{direction:'vertical',style:'classic',columns:3,photo_width:180,gap:24},items:[{photo:'',name:'',title:'',bio:'',shape:'rectangle',orientation:'portrait',fit:'cover',zoom:1,focal_x:50,focal_y:50}]},faq:{items:[{question:t('question'),answer:t('answer')}]},legacy_html:{html:''}
    }[type]);
  }
  function add(type) {
    if (blockCount(blocks()) >= 80) return message(t('limit'), true);
    mutate(() => { const index = selected < 0 ? blocks().length : selected + 1; const created=newBlock(type); blocks().splice(index,0,created); selected = index; activeStructureBlock=created; });
    canvas.children[selected]?.scrollIntoView({block:'nearest',behavior:'smooth'});
    canvas.children[selected]?.querySelector('[contenteditable],input')?.focus({preventScroll:true});
  }
  // Ready-to-edit section presets; all use the regular, validated block schema.
  const presetHeading=(title,level='h2')=>({
    ...newBlock('heading'),level,text:title,appearance:{font_weight:'heavy'}
  });
  const presetText=value=>({...newBlock('text'),html:el('p','',value).outerHTML});
  const presetButton=(text,url,variant='solid')=>({
    ...newBlock('button'),text,url,
    appearance:{variant,icon:'none',radius:12}
  });
  const presetSection=(children,layout='stack',tone='plain',appearance={})=>({
    ...newBlock('section'),tone,
    appearance:{layout,surface:'standard',gap:24,padding_y:20,...appearance},children
  });
  const insertSectionPreset=section=>{
    if(blockCount(blocks())+blockCount([section])>80)return message(t('limit'),true);
    mutate(()=>{
      selected=selected<0?blocks().length:selected+1;
      blocks().splice(selected,0,section);
      activeStructureBlock=section;
    });
    canvas.children[selected]?.scrollIntoView({block:'nearest',behavior:'smooth'});
  };
  function makeHeroPreset(kind) {
    if(kind==='friperi') {
      const introduction=presetSection([
        {...presetHeading('Make space for your next idea.','h1'),
          accent:'Built with FriPeri.',
          appearance:{font_size:88,font_weight:'heavy',accent_color:'#6dd2d0',accent_style:'color_only'}},
        presetText('A beautiful home for your writing, projects and stories. Create, personalize and publish with FriPeri.'),
        presetSection([presetButton('Discover FriPeri','/about'),presetButton('Get in touch','/contact','outline')],'actions')
      ]);
      return {
        ...presetSection([introduction,newBlock('brand_logo')],'two','custom',{
          surface:'full',content_width:1280,padding_y:110,padding_x:30,gap:38,
          min_height:640,edge:'wave',edge_color:'#ffffff',
          landing_style:'hero',svg_pattern:'ribbons',svg_primary:'#7161bd',
          svg_secondary:'#6dd2d0',svg_opacity:72
        }),background:'#142e52',foreground:'#ffffff'
      };
    }
    if(kind==='designed') {
      const feature=(title,copy)=>presetSection([
        presetHeading(title,'h3'),presetText(copy)
      ],'stack','white',{padding_y:28,padding_x:24,gap:12,radius:22});
      return {
        ...presetSection([
          presetHeading('Designed for the way you create.'),
          presetText('Everything you need to turn a great idea into a distinctive website.'),
          presetSection([
            feature('Visual Page Builder','Bring your ideas to life with flexible sections and content blocks.'),
            feature('Color Templates','Build a consistent visual identity with curated palettes.'),
            feature('Organized Publishing','Keep pages, categories and posts organized in one place.'),
            feature('Media First','Make your content memorable with images and visual storytelling.'),
            feature('Flexible Layouts','Begin with a layout and adapt it to your project.'),
            feature('Publish Confidently','Preview your page and publish when it looks right.')
          ],'three','plain',{gap:20,padding_y:22})
        ],'stack','custom',{
          surface:'full',content_width:1280,padding_y:90,padding_x:30,
          gap:30,edge:'wave',edge_color:'#ffffff',landing_style:'features'
        }),background:'#f7f5ff',foreground:'#142e52'
      };
    }
    return {
      ...presetSection([
        presetHeading('For the curious. For the creative.'),
        presetText('Publish articles, research updates, portfolios, project pages and personal stories. Your content should shape the site — not the other way around.'),
        presetSection([presetButton('Start with an idea','/contact')],'actions')
      ],'stack','custom',{
        surface:'full',content_width:1100,padding_y:115,padding_x:30,
        gap:30,edge:'wave',edge_color:'#ffffff',
        landing_style:'contrast',svg_pattern:'waves',svg_primary:'#b5ecdd',
        svg_secondary:'#ffffff',svg_opacity:58
      }),background:'#6dd2d0',foreground:'#142e52'
    };
  }
  function makeTwoColumnPreset(kind) {
    const content=presetSection([
      presetHeading('Your story starts here'),
      presetText('Introduce your project, research or publication with a focused, readable paragraph.'),
      presetButton('Explore more','/about')
    ],'stack','plain',{padding_y:20,padding_x:20,gap:18});
    const secondary=presetSection([
      presetHeading('A second perspective'),
      presetText('Add another idea, a complementary description or useful background information.'),
      presetButton('Get in touch','/contact','outline')
    ],'stack','plain',{padding_y:20,padding_x:20,gap:18});
    const image={...newBlock('image'),alt:'Add a descriptive image'};
    const children=kind==='text-text'?[content,secondary]:
      kind==='image-text'?[image,content]:[content,image];
    return presetSection(children,'two','soft',{
      surface:'full',content_width:1280,padding_y:76,padding_x:30,
      gap:44,vertical_align:'center',edge:'flat'
    });
  }
  // Reusable editorial sections, composed entirely of standard editable blocks.
  function makeEditorialPreset(kind) {
    const sectionStyle={surface:'full',content_width:1240,padding_y:64,padding_x:32,gap:24,height_mode:'auto'};
    const card=(title,copy)=>({...presetSection([
      presetHeading(title,'h3'),presetText(copy)
    ],'stack','white',{height_mode:'auto',padding_y:24,padding_x:24,gap:12,radius:16}),foreground:'#17243b'});
    if(kind==='research'){
      return {...presetSection([
        presetHeading('Research & impact'),
        presetText('Introduce your research interests, methods and contributions.'),
        {...newBlock('stats'),width:'wide',items:[
          {value:'01',label:'Research focus'},{value:'02',label:'Methodology'},{value:'03',label:'Findings'}
        ],appearance:{columns:3,gap:16}},
        presetSection([
          card('Research questions','Describe the questions that guide your work.'),
          card('Methods & findings','Summarize your approach and key contributions.')
        ],'two','plain',{height_mode:'auto',gap:20,padding_y:8})
      ],'stack','custom',sectionStyle),background:'#eef5fb',foreground:'#17365d'};
    }
    if(kind==='projects'){
      const project=(title)=>({...presetSection([
        {...newBlock('image'),alt:'Add a project screenshot',width:'wide'},
        presetHeading(title,'h3'),presetText('Describe the project, its purpose and key features.')
      ],'stack','white',{height_mode:'auto',padding_y:20,padding_x:20,gap:12,radius:16}),foreground:'#17243b'});
      return {...presetSection([
        presetHeading('Selected projects'),
        presetText('Explore a collection of software, research and creative work.'),
        presetSection(['Project one','Project two','Project three'].map(project),'three','plain',{height_mode:'auto',gap:20,padding_y:8})
      ],'stack','custom',sectionStyle),background:'#e8f4ef',foreground:'#164e45'};
    }
    return {...presetSection([
      presetHeading('Resources & downloads'),
      presetText('Organize useful datasets, documentation, tools and other materials.'),
      presetSection([
        card('Datasets & corpora','Describe the available data and how to access it.'),
        card('Tools & libraries','Introduce reusable software and utilities.'),
        card('Documentation','Share guides, tutorials and reference materials.')
      ],'three','plain',{height_mode:'auto',gap:20,padding_y:8}),
      {...newBlock('list'),width:'wide',items:['Resource name — description and access information','Documentation — installation and usage','License — terms of reuse']}
    ],'stack','custom',sectionStyle),background:'#fff3e4',foreground:'#713f12'};
  }
  // Additional reusable sections: all content is editable and uses existing block types.
  function makeExtraPreset(kind){
    const base={surface:'full',height_mode:'auto',content_width:1240,padding_y:60,padding_x:28,gap:24,edge:'flat'};
    const stack=children=>presetSection(children,'stack','plain',{height_mode:'auto',padding_y:12,padding_x:12,gap:14,edge:'flat'});
    const panel=(children,layout='stack')=>presetSection(children,layout,'white',{height_mode:'auto',padding_y:24,padding_x:24,gap:14,radius:16,edge:'flat'});
    const heading=(text)=>presetHeading(text,'h3');
    const image=alt=>({...newBlock('image'),alt,width:'wide'});
    const wrap=(children,background,foreground='#17243b',layout='stack')=>({...presetSection(children,layout,'custom',base),background,foreground});
    if(kind==='profile')return wrap([
      image('Add a profile photograph'),
      stack([presetHeading('About me'),presetText('Introduce your background, interests and current work.'),presetButton('Contact me','/contact','outline')])
    ],'#eaf3f4','#17365d','split');
    if(kind==='publications')return wrap([
      presetHeading('Selected publications'),presetText('A selection of articles, books and conference papers.'),
      ...['Journal article','Conference paper','Book chapter'].map(title=>panel([heading(title),presetText('Author(s). Year. Publication title. Venue or publisher. Add a DOI or link when available.')]))
    ],'#f1f3f8');
    if(kind==='software')return wrap([
      stack([presetHeading('Software & tools'),presetText('Introduce your application, its main features and intended users.'),{...newBlock('list'),items:['Key feature','Supported platforms','Documentation and installation']},presetButton('Learn more','/about')]),
      image('Add a software screenshot')
    ],'#e8f4ef','#164e45','reverse_split');
    if(kind==='gallery')return wrap([
      presetHeading('Image gallery'),presetText('A collection of visual highlights.'),
      presetSection(Array.from({length:6},(_,i)=>image('Gallery image '+(i+1))),'three','plain',{height_mode:'auto',padding_y:0,padding_x:0,gap:16,edge:'flat'})
    ],'#f5f2fa');
    if(kind==='metrics')return wrap([
      presetHeading('At a glance'),presetText('Replace these example values with your own data.'),
      {...newBlock('stats'),width:'wide',items:[{value:'0',label:'Projects'},{value:'0',label:'Publications'},{value:'0',label:'Resources'},{value:'0',label:'Downloads'}],appearance:{columns:4,gap:16}}
    ],'#edf4fb','#17365d');
    if(kind==='faq')return wrap([
      presetHeading('Frequently asked questions'),presetText('Help visitors find the answers they need.'),
      {...newBlock('faq'),width:'wide',items:[{question:'Who is this for?',answer:'Describe your intended audience.'},{question:'How do I get started?',answer:'Explain the first steps.'},{question:'Where can I find support?',answer:'Add your preferred support channel.'}]}
    ],'#f5f5f8');
    if(kind==='contact')return wrap([
      presetHeading('Get in touch'),presetText('Have a question, an idea or a potential collaboration?'),
      presetSection([presetButton('Contact','/contact'),presetButton('About','/about','outline')],'actions','plain',{height_mode:'auto',padding_y:0,padding_x:0,gap:12,edge:'flat'})
    ],'#e9effb','#18365c');
    if(kind==='quote')return wrap([
      {...newBlock('quote'),width:'wide',text:'Add a meaningful quotation or a short testimonial.',attribution:'Jane Doe'}
    ],'#fff3e4','#713f12');
    return wrap([
      presetHeading('Latest updates'),presetText('Share recent news, releases or research notes.'),
      presetSection(['Latest news','Recent release','Research note'].map(title=>panel([heading(title),presetText('Add a short update and its date.')])), 'three','plain',{height_mode:'auto',padding_y:0,padding_x:0,gap:16,edge:'flat'})
    ],'#edf5f3','#164e45');
  }
  const symbols = {icon_button:'◎',icon:'✧',section:'▥',heading:'H',text:'¶',list:'☷',table:'▦',chart:'▥',image:'▧',video:'▷',button:'↗',quote:'❝',callout:'!',stats:'№',team:'♙',faq:'?',divider:'―',category:'▤',legacy_html:'<>',brand_logo:'✦'};
  Object.keys(symbols).forEach(type => {
    const node = button('', () => add(type), 'builder-add-button');
    node.dataset.blockType = type;
    node.append(el('span','builder-block-symbol',symbols[type]),el('span','',type==='brand_logo'?'FriPeri Logo':type==='icon_button'?'Icon Button':type==='icon'?'Icon':t(type)));
    document.getElementById('builder-add-blocks').append(node);
    bindPaletteDrag(node,()=>newBlock(type));
  });
  const presets = document.getElementById('builder-section-presets');
  function makeCtaPreset(kind){
    const heading=(value,align='left')=>({...presetHeading(value),align,appearance:{font_size:44,font_weight:'heavy'}});
    const copy=(value,align='left')=>({...presetText(value),align});
    const action=(value,url,secondary=false)=>({...presetButton(value,url,secondary?'outline':'solid'),align:'center',appearance:{variant:secondary?'outline':'solid',hover_effect:'color',icon:secondary?'none':'arrow',button_background:secondary?'#ffffff':'#286e7a',button_hover:'#20435b',button_text:secondary?'#17365d':'#ffffff',button_hover_text:'#ffffff',border_color:'#286e7a',border_width:secondary?1:0,radius:12,padding_x:24,padding_y:14,width_mode:kind==='split'?'full':'auto'}});
    const actions=(vertical=false)=>({...presetSection([action('Get started','/about'),action('Contact us','/contact',true)],vertical?'stack':'actions','plain',{padding_y:0,padding_x:0,gap:12}),align:'center'});
    const wrap=(children,layout='stack',opts={})=>({...presetSection(children,layout,'custom',{surface:'full',height_mode:'auto',padding_y:54,padding_x:32,content_width:1240,gap:24,radius:20,edge:'flat',...opts}),background:'#e5f2ee',foreground:'#17243b',editor_name:'CTA — '+kind});
    if(kind==='split')return wrap([presetSection([heading('Take the next step with FriPeri.'),copy('Make your ideas visible, and give your work a place to grow.')],'stack','plain',{padding_y:0,padding_x:0,gap:12}),actions(true)],'custom',{grid_columns:2,grid_first:70,grid_second:30,mobile_layout:'stack'});
    if(kind==='banner')return {...wrap([heading('Explore TS Corpus.'),actions()],'custom',{grid_columns:2,grid_first:65,grid_second:35,padding_y:28,mobile_layout:'stack'}),background:'#edf4fb'};
    if(kind==='card')return wrap([heading('Discover LexiTR.','center'),copy('Explore language resources and take the next step in your research.','center'),actions()],'stack',{surface:'standard',radius:28,svg_pattern:'none'});
    return {...wrap([heading('Your ideas deserve a home.','center'),copy('Start with FriPeri and build a space that reflects your work.','center'),actions()],'stack',{svg_pattern:'waves',svg_primary:'#286e7a',svg_secondary:'#68b6b9',svg_opacity:20}),align:'center'};
  }
  const sectionPresetOptions = [
    {id:'cta-centered',title:'Centered CTA',hint:'Centered headline and two actions',create:()=>makeCtaPreset('centered')},
    {id:'cta-split',title:'Split CTA',hint:'Copy and vertically stacked buttons',create:()=>makeCtaPreset('split')},
    {id:'cta-banner',title:'Compact CTA Banner',hint:'Short horizontal action strip',create:()=>makeCtaPreset('banner')},
    {id:'cta-card',title:'CTA Card',hint:'Inset rounded promotional panel',create:()=>makeCtaPreset('card')},
    {id:'hero-friperi',title:'FriPeri Hero',hint:'Branded split hero with logo',create:()=>makeHeroPreset('friperi')},
    {id:'hero-features',title:'Feature Cards Hero',hint:'Designed for the way you create',create:()=>makeHeroPreset('designed')},
    {id:'hero-creative',title:'Creative Hero',hint:'For the curious. For the creative',create:()=>makeHeroPreset('curious')},
    {id:'two-text',title:'Two Column Text',hint:'Two balanced text columns',create:()=>makeTwoColumnPreset('text-text')},
    {id:'two-image-text',title:'Two Column Image + Text',hint:'Image on left, copy on right',create:()=>makeTwoColumnPreset('image-text')},
    {id:'two-text-image',title:'Two Column Text + Image',hint:'Copy on left, image on right',create:()=>makeTwoColumnPreset('text-image')},
    {id:'editorial-research',title:'Research Overview',hint:'Research introduction, metrics and methods',create:()=>makeEditorialPreset('research')},
    {id:'editorial-projects',title:'Project Showcase',hint:'Three editable project cards with images',create:()=>makeEditorialPreset('projects')},
    {id:'editorial-resources',title:'Resource Library',hint:'Datasets, tools and documentation',create:()=>makeEditorialPreset('resources')},
    {id:'extra-profile',title:'Personal Profile',hint:'Portrait and personal introduction',create:()=>makeExtraPreset('profile')},
    {id:'extra-publications',title:'Publications',hint:'Editable bibliography entries',create:()=>makeExtraPreset('publications')},
    {id:'extra-software',title:'Software Showcase',hint:'Application screenshot and features',create:()=>makeExtraPreset('software')},
    {id:'extra-gallery',title:'Image Gallery',hint:'Six editable image blocks',create:()=>makeExtraPreset('gallery')},
    {id:'extra-metrics',title:'Key Metrics',hint:'Four editable statistics',create:()=>makeExtraPreset('metrics')},
    {id:'extra-faq',title:'FAQ Section',hint:'Questions and answers',create:()=>makeExtraPreset('faq')},
    {id:'extra-contact',title:'Contact & CTA',hint:'Contact and about links',create:()=>makeExtraPreset('contact')},
    {id:'extra-quote',title:'Quote Banner',hint:'Quotation and attribution',create:()=>makeExtraPreset('quote')},
    {id:'extra-updates',title:'Latest Updates',hint:'Three editable update cards',create:()=>makeExtraPreset('updates')}
  ];
  for(const option of sectionPresetOptions){
    const preset=button('',()=>insertSectionPreset(option.create()),'builder-preset');
    preset.dataset.theme=option.id;
    preset.title=option.hint;
    const thumbnail=el('span','builder-preset-thumbnail');
    thumbnail.setAttribute('aria-hidden','true');
    thumbnail.append(el('span','builder-preset-copy'),el('span','builder-preset-visual'));
    const copy=el('span','builder-preset-info');
    copy.append(el('span','builder-preset-label',option.title),el('small','builder-preset-hint',option.hint));
    preset.append(thumbnail,copy,el('span','builder-preset-add','+'));
    preset.lastChild.setAttribute('aria-hidden','true');
    presets.append(preset);
    bindPaletteDrag(preset,option.create);
  }

  function safeURL(value, media = false) {
    if (/[\s\x00-\x1f\x7f\\]/.test(value)) return '';
    if (value.startsWith('/') && !value.startsWith('//')) return !media || /^\/static\/uploads\/[\w.-]+$/.test(value) ? value : '';
    try { const url = new URL(value); return (media ? url.protocol === 'https:' : ['https:','http:'].includes(url.protocol)) && !url.username && !url.password ? value : ''; } catch { return ''; }
  }
  function videoURL(value) {
    value = safeURL(value,true); if (!value) return null;
    const url = new URL(value, location.origin), host = url.hostname;
    let id = '';
    if (['youtube.com','www.youtube.com','m.youtube.com','youtube-nocookie.com','www.youtube-nocookie.com'].includes(host)) id = url.pathname === '/watch' ? url.searchParams.get('v') || '' : /^\/(embed|shorts)\//.test(url.pathname) ? url.pathname.split('/')[2] : '';
    if (host === 'youtu.be') id = url.pathname.slice(1);
    if (/^[\w-]{11}$/.test(id)) return {kind:'iframe',url:'https://www.youtube-nocookie.com/embed/'+id};
    if (['vimeo.com','www.vimeo.com','player.vimeo.com'].includes(host)) { id = url.pathname.split('/').filter(Boolean).pop(); if (/^\d{1,12}$/.test(id)) return {kind:'iframe',url:'https://player.vimeo.com/video/'+id}; }
    return /\.(mp4|webm|ogg)$/i.test(url.pathname) ? {kind:'video',url:value} : null;
  }
  // One reusable picker for every image field; never uploads a second copy.
  function chooseMedia(onSelected) {
    const dialog=el('dialog','builder-media-picker');
    dialog.setAttribute('aria-label','Choose from Media Library');
    dialog.style.cssText='width:min(920px,94vw);max-height:88vh;overflow:auto;border:1px solid #dce4f0;border-radius:14px;padding:20px;background:#fff;color:#192944';
    const head=el('div','');head.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:12px';
    head.append(el('h2','','Choose from Media Library'),button('Close',()=>dialog.close()));
    const search=el('input');search.type='search';search.placeholder='Search title, tags or filename';search.setAttribute('aria-label','Search images');
    search.style.cssText='width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:8px;margin:12px 0';
    const notice=el('p','');notice.setAttribute('role','status');
    const grid=el('div','');grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fill,minmax(135px,1fr));gap:12px';
    const nav=el('div','');nav.style.cssText='display:flex;justify-content:center;align-items:center;gap:12px;margin-top:16px';
    let requestId=0, delay, selectedURL='';
    const style=el('style');style.textContent='.builder-media-picker::backdrop{background:rgba(15,23,42,.65)}';
    dialog.append(style,head,search,notice,grid,nav);
    document.body.append(dialog);
    async function load(page=1) {
      const id=++requestId;
      grid.replaceChildren();nav.replaceChildren();notice.textContent='Loading images…';
      try {
        const params=new URLSearchParams({q:search.value,page:String(page)});
        const response=await fetch('/admin/media/picker?'+params,{credentials:'same-origin',cache:'no-store'});
        if(!response.ok)throw new Error('Could not load Media Library.');
        const data=await response.json();
        if(id!==requestId || !dialog.open)return;
        notice.textContent=data.count ? data.count+' images' : 'No matching images.';
        for(const item of data.images) {
          if(!/^\/static\/uploads\/[\w.-]+$/.test(item.url) || !safeURL(item.url,true))continue;
          const tile=button('',()=>{selectedURL=item.url;dialog.close();});
          tile.style.cssText='display:flex;flex-direction:column;gap:8px;align-items:stretch;white-space:normal;text-align:left;padding:8px;border:1px solid #dce4f0;border-radius:8px;background:#fff;color:#192944;min-width:0';
          const image=el('img');image.src=item.url;image.alt='';image.loading='lazy';image.style.cssText='width:100%;aspect-ratio:4/3;object-fit:contain;background:#eef2f7;border-radius:5px';
          const label=el('span','',item.title||item.name);label.style.cssText='font-size:12px;overflow-wrap:anywhere';
          tile.append(image,label);grid.append(tile);
        }
        if(data.page>1)nav.append(button('Previous',()=>load(data.page-1)));
        nav.append(el('span','','Page '+data.page+' of '+data.pages));
        if(data.page<data.pages)nav.append(button('Next',()=>load(data.page+1)));
      } catch(error) {
        if(id===requestId && dialog.open)notice.textContent=error.message;
      }
    }
    search.addEventListener('input',()=>{++requestId;clearTimeout(delay);grid.replaceChildren();nav.replaceChildren();delay=setTimeout(()=>load(),250);});
    dialog.addEventListener('close',()=>{++requestId;clearTimeout(delay);dialog.remove();if(selectedURL)onSelected(selectedURL);},{once:true});
    dialog.showModal();search.focus();load();
  }
  document.getElementById('post-cover-library')?.addEventListener('click',()=>chooseMedia(url=>{
    document.dispatchEvent(new CustomEvent('content:image-library-selected',{detail:url}));
  }));
  function libraryButton(callback) {
    const pick=button('',()=>chooseMedia(callback),'builder-tool builder-media-library-button');
    const icon=el('i','bi bi-images');icon.setAttribute('aria-hidden','true');
    pick.append(icon,el('span','','Choose from Media Library'));return pick;
  }
  async function upload(file, block, onUploaded = null) {
    if (!file) return;
    const limit = (block.type === 'image' ? 25 : 40) * 1024 * 1024;
    if (file.size > limit) return message(block.type === 'image'
      ? 'Image exceeds the 25 MB upload limit.' : 'Video exceeds the 40 MB upload limit.', true);
    const data = new FormData();data.set('editor_token',config.token);data.set('homepage_mode','custom');data.set('kind',block.type);data.set('file',file);
    busy++;updateStatus();message(t('uploading'));
    try {
      const response = await fetch(endpoint+'/upload',{method:'POST',body:data});
      const result = await responseJSON(response); if (!response.ok) throw new Error(result.error || t('error'));
      if (onUploaded) onUploaded(result.url);
      else mutate(() => { block.url = result.url; });
      message('');
    } catch(error) { message(error.message || t('error'),true); }
    finally { busy--;updateStatus(); }
  }
  function cleanRichPaste(html) {
    const template = document.createElement('template'); template.innerHTML = html;
    const allowed = new Set('strong b em i u s strike del ins sub sup mark small span a br p div img h1 h2 h3 h4 h5 h6 blockquote pre code kbd samp var abbr cite q hr ul ol li dl dt dd table caption thead tbody tfoot tr th td figure figcaption details summary'.split(' '));
    const clean = parent => {
      for (const node of [...parent.childNodes]) {
        if (node.nodeType === Node.COMMENT_NODE) { node.remove(); continue; }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = node.localName;
        if (['script','style','iframe','object','svg','math','template','link','meta'].includes(tag)) { node.remove(); continue; }
        clean(node);
        if (!allowed.has(tag)) { node.replaceWith(...node.childNodes); continue; }
        for (const attribute of [...node.attributes]) {
          const {name,value} = attribute;
          if (['title','dir','colspan','rowspan','scope','start','value','alt'].includes(name)) continue;
          if (name === 'href' && tag === 'a' && (safeURL(value) || /^(#[A-Za-z][\w:.-]*|mailto:[^\s<>"\\]+|tel:[+0-9().-]+)$/.test(value))) continue;
          if (name === 'src' && tag === 'img' && safeURL(value,true)) continue;
          if (name === 'style') {
            const style = document.createElement('span').style;
            for (const key of ['text-align','color','background-color','font-size','font-weight','font-style','vertical-align','text-decoration','font-family','line-height','margin-left']) {
              const value = node.style.getPropertyValue(key);
              if (value && !/url|var\(|expression|[\\<>]/i.test(value)) style.setProperty(key,value);
            }
            node.setAttribute('style',style.cssText); continue;
          }
          node.removeAttribute(name);
        }
        if (tag === 'img') {
          if (!node.getAttribute('src')) node.remove();
          else node.className = 'rich-image rich-image-none rich-image-width-40';
        }
      }
    };
    clean(template.content); return template.innerHTML;
  }
  function richToolbar(editor, block) {
    const escaped = key => el('span', '', t(key)).innerHTML;
    const toolbar = el('div', 'builder-rich-toolbar');
    toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', t('formatting'));
    let range = null;
    const remember = () => {
      const selection = window.getSelection();
      if (selection.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) range = selection.getRangeAt(0).cloneRange();
    };
    ['keyup', 'mouseup', 'input', 'focusout'].forEach(event => editor.addEventListener(event, remember));
    const restore = () => {
      editor.focus();
      const selection = window.getSelection();
      if (!range || !editor.contains(range.commonAncestorContainer)) {
        range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
      }
      selection.removeAllRanges(); selection.addRange(range);
    };
    const commit = () => { block.html = editor.innerHTML; remember(); change(); };
    const command = (name, value = null) => {
      checkpoint(); restore(); document.execCommand('styleWithCSS', false, true);
      document.execCommand(name, false, value); commit();
    };
    const settings = el('div', 'builder-rich-settings');
    const tools = el('div', 'builder-rich-tools'); toolbar.append(settings, tools);
    const icons = {
      bold: '<path d="M6 4h7a4 4 0 0 1 0 8H6m0 0h8a4 4 0 0 1 0 8H6V4"/>',
      italic: '<path d="M10 4h10M4 20h10M15 4 9 20"/>',
      underline: '<path d="M6 3v7a6 6 0 0 0 12 0V3M4 21h16"/>',
      strikethrough: '<path d="M18 6c-2-4-12-3-12 2 0 5 12 3 12 8 0 5-10 6-13 2M3 12h18"/>',
      subscript: '<path d="m4 5 9 10m0-10L4 15m13 1c0-3 5-3 5 0 0 2-5 3-5 6h5"/>',
      superscript: '<path d="m4 9 9 10m0-10L4 19m13-16c0-3 5-3 5 0 0 2-5 3-5 6h5"/>',
      bullet_list: '<path d="M9 5h12M9 12h12M9 19h12"/><circle cx="3" cy="5" r="1"/><circle cx="3" cy="12" r="1"/><circle cx="3" cy="19" r="1"/>',
      ordered: '<path d="M10 5h11M10 12h11M10 19h11M3 2h1v6M2 8h4M2 15c0-3 4-3 4 0l-4 6h4"/>',
      indent: '<path d="M3 4h18M10 9h11M10 15h11M3 20h18m0-11 3 3-3 3"/>',
      outdent: '<path d="M3 4h18M10 9h11M10 15h11M3 20h18m3-11-3 3 3 3"/>',
      left: '<path d="M3 4h18M3 9h12M3 15h18M3 20h12"/>',
      center: '<path d="M3 4h18M6 9h12M3 15h18M6 20h12"/>',
      right: '<path d="M3 4h18M9 9h12M3 15h18M9 20h12"/>',
      justify: '<path d="M3 4h18M3 9h18M3 15h18M3 20h18"/>',
      clear_format: '<path d="M4 4h14M11 4 7 18m7-5 7 7m0-7-7 7"/>',
      link: '<path d="m10 7 3-3a5 5 0 0 1 7 7l-3 3m-3 3-3 3a5 5 0 0 1-7-7l3-3m1 6 8-8"/>',
      unlink: '<path d="m10 7 3-3a5 5 0 0 1 7 7l-2 2m-4 4-3 3a5 5 0 0 1-7-7l2-2M3 3l18 18"/>',
      inline_code: '<path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18"/>',
      divider: '<path d="M3 12h18"/>',
      table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
      add_row: '<path d="M3 3h18v10H3zM3 8h18M12 16v6M9 19h6"/>',
      add_column: '<path d="M3 3h10v18H3zM8 3v18M16 12h6M19 9v6"/>',
      remove_row: '<path d="M3 3h18v10H3zM3 8h18M9 19h6"/>',
      remove_column: '<path d="M3 3h10v18H3zM8 3v18M16 12h6"/>'
    };
    const groups = new Map();
    const groupFor = key => ['bullet_list','ordered','indent','outdent'].includes(key) ? 'list'
      : ['left','center','right','justify'].includes(key) ? 'align'
      : ['table','add_row','add_column','remove_row','remove_column'].includes(key) ? 'table'
      : ['link','unlink','inline_code','definition_list','disclosure','divider'].includes(key) ? 'add' : 'formatting';
    const add = (key, action) => {
      const tool = button(t(key), action); tool.title = t(key); tool.setAttribute('aria-label', t(key));
      if (icons[key]) {
        tool.classList.add('builder-icon-tool');
        tool.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+icons[key]+'</svg>';
      }
      const keyGroup = groupFor(key);
      if (!groups.has(keyGroup)) {
        const group = el('div','builder-rich-group'); group.setAttribute('role','group'); group.setAttribute('aria-label',t(keyGroup));
        groups.set(keyGroup, group); tools.append(group);
      }
      tool.addEventListener('mousedown', event => { remember(); event.preventDefault(); }); groups.get(keyGroup).append(tool);
    };
    const choice = (key, options, action) => {
      const label = el('label', 'builder-rich-choice'); label.append(el('span', '', t(key)));
      const input = el('select'); options.forEach(([value, title]) => input.add(new Option(title, value)));
      // A select must not retain a one-time formatting action as its permanent state.
      input.addEventListener('change', () => {
        if (!input.value) return;
        action(input.value);
        if (key === 'semantic') input.value = '';
      });
      label.append(input); settings.append(label);
      return input;
    };
    const wrap = tag => {
      checkpoint(); restore();
      const node = document.createElement(tag);
      node.append(range.extractContents());
      if (!node.hasChildNodes()) node.textContent = t('text_hint');
      range.insertNode(node); range.selectNodeContents(node); commit();
    };
    choice('paragraph', [['p', t('paragraph')], ...[1,2,3,4,5,6].map(n => ['h'+n, 'H'+n]), ['blockquote', t('quote')], ['pre', t('code_block')]], value => command('formatBlock', value));
    for (const [name,key] of [['bold','bold'],['italic','italic'],['underline','underline'],['strikeThrough','strikethrough'],['subscript','subscript'],['superscript','superscript'],['insertUnorderedList','bullet_list'],['insertOrderedList','ordered'],['indent','indent'],['outdent','outdent'],['justifyLeft','left'],['justifyCenter','center'],['justifyRight','right'],['justifyFull','justify'],['removeFormat','clear_format'],['unlink','unlink']]) add(key, () => command(name));
    add('link', () => {
      remember(); const value = prompt(t('url'));
      if (!value) return;
      if (!safeURL(value) && !/^(#[A-Za-z][\w:.-]*|mailto:[^\s<>"\\]+|tel:[+0-9().-]+)$/.test(value)) return message(t('invalid'), true);
      command('createLink', value);
    });
    add('inline_code', () => wrap('code'));
    const semanticTags = new Set(['code','mark','small','kbd','abbr','cite']);
    const clearSemantic = () => {
      checkpoint(); restore();
      const active = range.startContainer.nodeType === Node.ELEMENT_NODE
        ? range.startContainer : range.startContainer.parentElement;
      const semantic = active?.closest?.('code,mark,small,kbd,abbr,cite');
      if (semantic && editor.contains(semantic)) {
        const parent=semantic.parentNode, next=semantic.nextSibling;
        while (semantic.firstChild) parent.insertBefore(semantic.firstChild,semantic);
        semantic.remove();
        range=document.createRange();
        if (next && parent.contains(next))range.setStartBefore(next);
        else {range.selectNodeContents(parent);range.collapse(false);}
        range.collapse(true);
        commit(); restore();
      } else {
        document.execCommand('removeFormat',false,null);
        commit();
      }
    };
    choice('semantic', [
      ['','Select semantic format…'], ['remove','Normal text / Remove semantic'],
      ['code',t('inline_code')],['mark',t('highlight')],['small',t('small_text')],
      ['kbd',t('keyboard')],['abbr',t('abbreviation')],['cite',t('citation')]
    ], value => {
      if (value === 'remove') return clearSemantic();
      if (!semanticTags.has(value)) return;
      wrap(value);
      if (value === 'abbr') {
        const semantic = range.startContainer.nodeType === Node.ELEMENT_NODE
          ? range.startContainer.closest('abbr') : range.startContainer.parentElement?.closest('abbr');
        const title=prompt(t('abbreviation'));
        if(title && semantic){semantic.title=title;commit();}
      }
    });
    add('definition_list', () => command('insertHTML', '<dl><dt>'+escaped('heading')+'</dt><dd>'+escaped('item')+'</dd></dl><p><br></p>'));
    // HTML details defaults to COLLAPSED; "open" is intentionally absent.
    add('disclosure', () => command('insertHTML',
      '<details><summary>'+escaped('heading')+'</summary><p>'+escaped('item')+'</p></details><p><br></p>'));
    add('divider', () => command('insertHorizontalRule'));
    choice('font_family', [['sans-serif',t('sans_serif')],['serif',t('serif')],['monospace',t('monospace')]], value => command('fontName', value));
    choice('font_size', [12,14,16,18,20,24,32,48,72].map(n => [String(n), n+' px']), value => {
      checkpoint(); restore();
      const span = document.createElement('span'); span.style.fontSize = value+'px';
      span.append(range.extractContents()); if (!span.hasChildNodes()) span.textContent = t('text_hint');
      range.insertNode(span); range.selectNodeContents(span); commit();
    });
    for (const [key,name,value] of [['text_color','foreColor','#17243b'],['highlight','hiliteColor','#ffff00']]) {
      const label = el('label','builder-rich-choice'); label.append(el('span','',t(key)));
      const input = el('input'); input.type='color'; input.value=value;
      input.addEventListener('input', () => command(name,input.value)); label.append(input); settings.append(label);
    }
    choice('direction', [['auto',t('automatic')],['ltr','LTR'],['rtl','RTL']], value => {
      checkpoint(); restore();
      const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const paragraph = node.closest('p,div,h1,h2,h3,h4,h5,h6,li,blockquote,pre');
      if (paragraph && paragraph !== editor && editor.contains(paragraph)) paragraph.dir = value;
      else { const wrapper=document.createElement('div'); wrapper.dir=value; wrapper.append(...editor.childNodes); editor.append(wrapper); }
      commit();
    });
    add('table', () => {
      const rows = Number(prompt(t('table_rows'), '3')); if (!Number.isInteger(rows) || rows < 1 || rows > 30) return;
      const columns = Number(prompt(t('table_columns'), '3')); if (!Number.isInteger(columns) || columns < 1 || columns > 8) return;
      command('insertHTML', '<table><caption>'+escaped('caption')+'</caption><tbody>'+Array.from({length:rows}, (_,r) => '<tr>'+Array.from({length:columns}, () => r === 0 ? '<th scope="col">'+escaped('heading')+'</th>' : '<td>'+escaped('item')+'</td>').join('')+'</tr>').join('')+'</tbody></table><p><br></p>');
    });
    const tableAction = action => {
      checkpoint(); restore();
      const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const cell = node.closest('td,th'); if (!cell || !editor.contains(cell)) return;
      const table = cell.closest('table'); action(cell, table); commit();
    };
    add('add_row', () => tableAction((cell,table) => {
      if (table.rows.length >= 30) return;
      const row = table.insertRow(cell.parentElement.rowIndex+1);
      Array.from(cell.parentElement.cells).forEach(() => row.insertCell().append(document.createElement('br')));
    }));
    add('add_column', () => tableAction((cell,table) => {
      if (cell.parentElement.cells.length >= 8) return;
      const index=cell.cellIndex;
      Array.from(table.rows).forEach(row => { const next=document.createElement(row.rowIndex === 0 ? 'th' : 'td'); next.append(document.createElement('br')); row.insertBefore(next,row.cells[index+1] || null); });
    }));
    add('remove_row', () => tableAction((cell,table) => { table.deleteRow(cell.parentElement.rowIndex); if (!table.rows.length) table.remove(); }));
    add('remove_column', () => tableAction((cell,table) => { const index=cell.cellIndex; Array.from(table.rows).forEach(row => { if(row.cells[index]) row.deleteCell(index); }); if (!table.rows[0]?.cells.length) table.remove(); }));
    return toolbar;
  }

  function inlineImages(editor, block) {
    const panel = el('details','builder-inline-images');
    const summary=el('summary','',t('inline_image'));
    const badge=el('span','builder-image-pending-badge',t('image_pending_short'));
    badge.hidden=true;summary.append(badge);panel.append(summary);
    const feedback=el('p','builder-image-feedback',t('image_apply_help'));
    feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
    const controls=el('div','builder-inline-image-controls');
    let selectedImage=null, insertionRange=null, insertionBlock=null, appliedValues='';
    const rangeInsideEditor=(candidate)=>candidate && editor.contains(candidate.commonAncestorContainer);
    const rememberRange=()=>{
      const selection=window.getSelection();
      if(!selection?.rangeCount || !editor.contains(selection.anchorNode)
          || !editor.contains(selection.focusNode))return;
      const next=selection.getRangeAt(0);
      // Do not replace a carefully saved caret when leaving text for the settings panel.
      if(!rangeInsideEditor(next))return;
      insertionRange=next.cloneRange();
      const node=next.startContainer.nodeType===Node.ELEMENT_NODE
        ? next.startContainer : next.startContainer.parentElement;
      insertionBlock=node.closest('p,div,li,blockquote,h1,h2,h3,h4,h5,h6,pre');
      if(!insertionBlock || !editor.contains(insertionBlock))insertionBlock=null;
    };
    ['keyup','mouseup','pointerup','input','focusout'].forEach(type=>editor.addEventListener(type,rememberRange));
    const observeSelection=()=>{
      if(!editor.isConnected){
        document.removeEventListener('selectionchange',observeSelection);
        return;
      }
      const selection=window.getSelection();
      if(selection?.anchorNode && editor.contains(selection.anchorNode))rememberRange();
    };
    document.addEventListener('selectionchange',observeSelection);
    const inputField=(label,type='text')=>{
      const wrapper=el('label','builder-field'),input=el('input');
      input.type=type;wrapper.append(el('span','',label),input);controls.append(wrapper);return input;
    };
    const url=inputField(t('url'));url.placeholder='https://… /static/uploads/…';
    const alt=inputField(t('alt'));alt.maxLength=500;
    const choose=(label,options,initial)=>{
      const wrapper=el('label','builder-field'),input=el('select');
      options.forEach(([key,text])=>input.add(new Option(text,key)));
      input.value=initial;wrapper.append(el('span','',label),input);controls.append(wrapper);return input;
    };
    const flow=choose(t('image_flow'),[
      ['left',t('image_left')],['right',t('image_right')],['none',t('image_none')]
    ],'right');
    const width=choose(t('image_width'),['25','40','50','100'].map(x=>[x,x+'%']),'25');
    const advanced=window.FriPeriInlineImage?.attach(controls,()=>selectedImage);
    const placement=choose('Insert image',[
      ['caret','At selected cursor position'],
      ['before','Before selected paragraph'],
      ['after','After selected paragraph'],
      ['start','Beginning of text'],
      ['end','End of text']
    ],'caret');
    const placementHelp=el('p','builder-help builder-inline-placement-help',
      'Click inside the text to position the cursor, then choose the image. '+
      'For text wrapping, select Left or Right and place the image before the relevant paragraph.');
    controls.append(placementHelp);
    const capture=button('Use current text cursor',()=>{
      const selection=window.getSelection();
      if(selection?.rangeCount && editor.contains(selection.anchorNode))rememberRange();
      if(!insertionRange){
        feedback.textContent='Click in your text first to choose where the image should appear.';
        return;
      }
      selectedImage=null;
      remove.disabled=true;
      feedback.textContent='Cursor saved. Apply or upload an image to insert it here.';
      panel.open=true;
    },'builder-inline-position-button');
    controls.append(capture);
    const values=()=>JSON.stringify([url.value.trim(),alt.value,flow.value,width.value,placement.value,advanced?.values()]);
    appliedValues=values();
    const updatePending=(applied=false)=>{
      const pending=values()!==appliedValues;
      panel.classList.toggle('has-pending-image',pending);badge.hidden=!pending;
      apply.disabled=!pending && !!selectedImage;
      apply.textContent=t(selectedImage?'image_update_action':'image_insert_action');
      feedback.textContent=t(pending?'image_pending_help':applied?'image_applied_help':'image_apply_help');
    };
    [url,alt,flow,width,placement].forEach(input=>{
      input.addEventListener('input',()=>updatePending());
      input.addEventListener('change',()=>updatePending());
    });
    advanced?.onChange(()=>updatePending());
    const commit=action=>{
      checkpoint();action();block.html=editor.innerHTML;checkpoint();
    };
    function positionRange(){
      const candidate=insertionRange && rangeInsideEditor(insertionRange)
        ? insertionRange.cloneRange():null;
      const range=document.createRange();
      if(placement.value==='start'){
        range.selectNodeContents(editor);range.collapse(true);return range;
      }
      if(placement.value==='end'){
        range.selectNodeContents(editor);range.collapse(false);return range;
      }
      if(placement.value==='before' || placement.value==='after'){
        const element=insertionBlock && editor.contains(insertionBlock)?insertionBlock:null;
        if(element){
          if(placement.value==='before')range.setStart(element,0);
          else range.selectNodeContents(element),range.collapse(false);
          range.collapse(true);return range;
        }
      }
      if(candidate){
        candidate.collapse(true);return candidate;
      }
      // No caret was selected: insert at the beginning, not silently at the end.
      range.selectNodeContents(editor);range.collapse(true);return range;
    }
    function insertImage(src){
      if(!safeURL(src,true))return message(t('invalid'),true);
      commit(()=>{
        const existing=selectedImage && editor.contains(selectedImage)?selectedImage:null;
        const image=existing || el('img');
        image.src=src;image.alt=alt.value;
        image.className='rich-image rich-image-'+flow.value+' rich-image-width-'+width.value;
        image.loading='lazy';image.decoding='async';
        advanced?.apply(image);
        if(!existing){
          const range=positionRange();
          // A collapsed caret is never allowed to delete selected user text.
          range.collapse(true);range.insertNode(image);
        }
        selectedImage=image;
        insertionRange=document.createRange();
        insertionRange.setStartAfter(image);insertionRange.collapse(true);
        insertionBlock=image.closest('p,div,li,blockquote,h1,h2,h3,h4,h5,h6,pre');
        editor.focus();
        const selection=window.getSelection();
        selection.removeAllRanges();selection.addRange(insertionRange);
      });
      remove.disabled=false;appliedValues=values();updatePending(true);message('');
    }
    const apply=button(t('image_apply'),()=>{
      const src=safeURL(url.value.trim(),true);
      if(!src){message(t('invalid'),true);url.focus();return;}
      try{insertImage(src);}catch(error){message(error.message,true);}
    });
    apply.classList.add('builder-image-apply');
    const remove=button(t('image_remove'),()=>{
      if(selectedImage && editor.contains(selectedImage))commit(()=>selectedImage.remove());
      selectedImage=null;remove.disabled=true;url.value='';alt.value='';advanced?.reset();
      appliedValues=values();updatePending();
    });
    const file=inputField(t('upload'),'file');
    file.accept='image/png,image/jpeg,image/webp';
    file.addEventListener('change',()=>upload(file.files[0],{type:'image'},value=>{
      if(!editor.isConnected)return;
      if(safeURL(value,true)){url.value=value;try{insertImage(value);}catch(error){message(error.message,true);}}
      else message(t('invalid'),true);
    }));
    editor.addEventListener('click',event=>{
      const image=event.target.closest('img');
      if(image && editor.contains(image)){
        selectedImage=image;remove.disabled=false;
        url.value=image.getAttribute('src') || '';alt.value=image.alt;
        flow.value=['left','right','none'].find(v=>image.classList.contains('rich-image-'+v))||'none';
        width.value=['25','40','50','100'].find(v=>image.classList.contains('rich-image-width-'+v))||'40';
        advanced?.load(image);
        appliedValues=values();updatePending();panel.open=true;
      } else {
        // Returning to text means the next image is a NEW insertion.
        selectedImage=null;remove.disabled=true;rememberRange();advanced?.reset();updatePending();
      }
    });
    const actions=el('div','builder-actions');
    actions.append(apply,remove);
    panel.append(controls,libraryButton(value=>{
      if(!editor.isConnected)return;
      url.value=value;try{insertImage(value);}catch(error){message(error.message,true);}
    }),feedback,actions,el('p','builder-help',
      'Place the cursor in the paragraph where the image belongs. '+
      'Upload or apply the image; choose Left or Right to wrap text around it. '+
      'Click an existing image in the text to update it.'));
    updatePending();return panel;
  }
  function media(block, body) {
    if (block.type === 'image' && safeURL(block.url,true)) {
      const figure=el('figure','friperi-image-figure');
      const frame=el('span','friperi-image-frame');
      const image=el('img');image.src=block.url;image.alt=block.alt;
      image.loading=block.appearance?.loading || 'lazy';
      image.decoding=block.appearance?.decoding || 'async';
      image.fetchPriority=block.appearance?.fetch_priority || 'auto';
      frame.append(image);const stage=el('span','friperi-image-stage');stage.append(frame);figure.append(stage);
      if(block.caption)figure.append(el('figcaption','',block.caption));
      body.append(figure);
    } else if (block.type === 'video' && videoURL(block.url)) {
      const source = videoURL(block.url); const node = el(source.kind); node.src=source.url;
      if (source.kind === 'video') {node.controls=true;node.preload='metadata';} else {node.title=block.alt || t('video');node.loading='lazy';node.allowFullscreen=true;}
      body.append(node);
    } else {body.append(el('div','builder-media-placeholder',symbols[block.type]+' '+t(block.type)));}
    const controls = el('div','builder-media-fields');
    const urlField = field(t('url'),block.url,value => {block.url=value;});
    urlField.querySelector('input').addEventListener('change',() => render());
    controls.append(urlField);
    const uploadField = el('label','builder-field');uploadField.append(el('span','',t('upload')));
    const file = el('input');file.type='file';file.accept=block.type==='image'?'image/png,image/jpeg,image/webp':'video/mp4,video/webm';
    file.addEventListener('change',()=>upload(file.files[0],block));
    if(block.type==='image' && block.url.startsWith('/static/uploads/')) controls.append(button(t('crop'),async()=>{
      const source=file.files[0] || block.url;
      if(!source)return;
      busy++;updateStatus();
      try { const cropped=await window.cropContentImage(source);if(cropped)await upload(cropped,block); }
      finally {busy--;updateStatus();}
    }));uploadField.append(file);controls.append(uploadField);
    if(block.type==='image')controls.append(libraryButton(value=>mutate(()=>{block.url=value;})));
    controls.append(field(t('alt'),block.alt,value=>{block.alt=value;}),field(t('caption'),block.caption,value=>{block.caption=value;}));
    if(block.type==='image'){
      const link=el('div','builder-image-link-settings');
      link.append(field('Image link (optional)',block.link_url || '',value=>{block.link_url=value.trim();}));
      link.append(select('Open link',block.link_target || 'same_tab',
        [['same_tab','Same tab'],['new_tab','New tab']],value=>{block.link_target=value;}));
      controls.append(link);
      controls.append(el('p','builder-help','Alternative text describes meaningful images for accessibility. Leave it empty only for purely decorative images. Link URLs are checked on publish.'));
    }
    body.append(controls);if(block.type==='video')body.append(el('p','builder-help',t('video_help')));
  }
  const sectionControls = [
    ['section_layout', [
      ['layout',['stack','two','split','reverse_split','three','six','actions','custom']],['grid_columns',2,3,2],['grid_first',1,100,70],['grid_second',1,100,30],['grid_third',1,100,30],['grid_align',['stretch','start','center','end']],['surface',['standard','full']],
       ['height_mode',['viewport','auto','custom']],
      ['vertical_align',['start','center','end']],['content_width',360,1920,1240],['min_height',0,1200,0],
      ['padding_y',0,200,68],['padding_x',0,120,42],['gap',0,100,24],['radius',0,120,20]
    ]],
    ['section_background', [
      ['background_fit',['cover','contain']],['background_position',['center','left','right','top','bottom']],
      ['overlay_color','color','#131c32'],['overlay_opacity',0,100,0],
      ['landing_style',['none','hero','intro','features','showcase','steps','contrast','closing']],
      ['edge',['flat','wave']],['edge_color','color','#f7f8f5']
    ]]
  ];
  const shapePaths={wave:'M0 45C240 8 360 68 670 42S1190 14 1440 45V80H0Z',diagonal:'M0 0L1440 80H0Z',reverse_diagonal:'M0 80L1440 0V80Z',curve:'M0 0Q720 130 1440 0V80H0Z',triangle:'M0 80L720 0L1440 80Z',double_wave:'M0 46C360 4 440 74 780 40S1200 12 1440 48V80H0Z'};
  const shapeControls=side=>[[`edge_${side}_shape`,['none',...Object.keys(shapePaths)]],[`edge_${side}_height`,12,180,64],[`edge_${side}_color`,'color','#ffffff'],[`edge_${side}_secondary`,'color','#68b6b9'],[`edge_${side}_opacity`,0,100,100],[`edge_${side}_flip`,['no','yes']]];
  function updateShapeDividers(body,a){
    for(const side of ['top','bottom']){
      const prefix='edge_'+side+'_',shape=a[prefix+'shape']||'none';
      body.dataset[side==='top'?'shapeTop':'shapeBottom']=shape;
      const existing=body.querySelector(':scope > .section-shape-divider[data-side="'+side+'"]');
      if(existing)existing.remove();
      if(!shapePaths[shape])continue;
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('class','section-shape-divider');svg.setAttribute('viewBox','0 0 1440 80');svg.setAttribute('preserveAspectRatio','none');svg.setAttribute('aria-hidden','true');
      svg.dataset.side=side;svg.dataset.flip=a[prefix+'flip']||'no';
      for(const [key,value] of [['height',(a[prefix+'height']??64)+'px'],['opacity',(a[prefix+'opacity']??100)+'%'],['color',a[prefix+'color']||'#ffffff'],['secondary',a[prefix+'secondary']||'#68b6b9']])svg.style.setProperty('--shape-'+key,value);
      const path=(name,d)=>{const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('class',name);p.setAttribute('d',d);svg.append(p);};
      if(shape==='double_wave')path('shape-secondary','M0 22C360 0 440 49 780 20S1200 0 1440 25V80H0Z');
      path('shape-primary',shapePaths[shape]);body.append(svg);
    }
    const legacy=body.querySelector(':scope > .section-edge');
    if(legacy)legacy.hidden=('edge_bottom_shape' in a)||a.edge!=='wave';
    body.dataset.edge='edge_bottom_shape' in a?'flat':a.edge||'flat';
    for(const side of ['top','bottom'])body.style.setProperty('--block-edge-'+side+'-height',(a['edge_'+side+'_height']??64)+'px');
  }
  const layerControls=[['layer_mode',['normal','overlap']],['layer_overlap',0,160,48],['layer_x',-80,80,0],['layer_y',-80,80,0],['layer_order',['back','normal','front']],['surface_opacity',0,100,100],['layer_mobile',['reset','keep']]];
  const responsiveControls=device=>[[device+'_layout',['auto','stack','two','three','actions']],[device+'_padding_x',0,120,24],[device+'_padding_y',0,200,32],[device+'_gap',0,100,16],[device+'_min_height',0,1200,0],[device+'_align',['auto','left','center','right']],[device+'_visibility',['show','hide']]];
  const appearanceFields = {
    section: [...sectionControls.flatMap(([, fields]) => fields),...layerControls,...responsiveControls('tablet'),...responsiveControls('mobile'),...shapeControls('top'),...shapeControls('bottom'),
      ['svg_pattern'],['svg_primary'],['svg_secondary'],['svg_opacity']],
    heading: [['font_size',18,160,48],['font_weight',['normal','bold','heavy']],['font_family',['inherit','sans','serif','monospace']],['font_style',['normal','italic']],['line_height',90,220,115],['letter_spacing',-8,20,0],['text_transform',['none','uppercase','lowercase','capitalize']],['max_width',200,1600,960],['accent_color','color','#2563eb'],['accent_opacity',0,100,100],['accent_style',['color_only','underline']],['accent_new_line',['yes','no']],['accent_font_size',18,160,48],['accent_font_weight',['normal','medium','semibold','bold','heavy']],['accent_font_style',['normal','italic']],['accent_font_family',['sans','serif','monospace']]],
    list: [['font_size',10,72,18],['font_family',['sans','serif','monospace']],['font_weight',['normal','medium','semibold','bold','heavy']],['font_style',['normal','italic']],['item_gap',0,48,8]],
    table: [['cell_background','color','#ffffff'],['cell_color','color','#17243b'],['header_background','color','#eef2ff'],['header_color','color','#17243b']],
    divider: [['padding_top',0,240,36],['padding_bottom',0,240,36]],
    icon: [['icon_size',12,160,48],['icon_color','color',config.design?.accent||'#286e7a'],
      ['background_mode',['none','circle','rounded','square']],['frame_size',24,220,84],
      ['frame_color','color','#e6f2f0'],['radius',0,80,16],['shadow',['none','soft','medium']]],
    icon_button: [['button_background','color',config.design?.accent || '#286e7a'],['button_hover','color',config.design?.navHover || '#20435b'],['button_text','color','#ffffff'],['button_hover_text','color','#ffffff'],['font_size',10,48,20],['font_weight',['normal','italic','medium','semibold','semibold_italic','bold','heavy']],['variant',['solid','outline','ghost','text_link','underlined']],['width_mode',['auto','full','custom']],['width_px',40,1200,64],['height',24,240,52],['radius',0,120,12],['target',['same_tab','new_tab']]],
    button: [['button_background','color',config.design?.accent || '#286e7a'],['button_hover','color',config.design?.navHover || '#20435b'],['button_text','color','#ffffff'],['button_hover_text','color','#ffffff'],['font_size',10,48,16],['font_weight',['normal','italic','medium','semibold','semibold_italic','bold','heavy']],['width_mode',['auto','full','custom']],['width_px',40,1200,240],['height',24,240,56],['radius',0,120,100],
      ['variant',['plain','solid','outline','ghost','text_link','underlined']],
      ['icon',['none','arrow','external',
       'arrow-up-light','arrow-up-heavy','arrow-down-light','arrow-down-heavy',
       'arrow-left-light','arrow-left-heavy','arrow-right-light','arrow-right-heavy']],
      ['hover_effect',['none','color','lift']],
      ['border_width',0,8,0],['border_color','color','#2563eb'],['padding_x',0,96,24],['padding_y',0,48,16],['target',['same_tab','new_tab']]],
    image: [
      ['composition',['normal','offset','overlap']],['image_offset_x',-160,160,0],['image_offset_y',-160,160,0],['image_rotation',-20,20,0],['image_layer',['back','normal','front']],['image_mobile',['reset','keep']],['backplate',['none','solid','outline','dots']],['backplate_color','color','#a7b9de'],['backplate_x',-60,60,16],['backplate_y',-60,60,16],['backplate_radius',0,120,14],['backplate_border',1,12,2],['image_shape',['default','circle','arch','asymmetric']],
      ['ratio',['original','square','four_three','three_two','wide','portrait','cinema']],
      ['fit',['cover','contain','fill','scale-down']],
      ['position',['center','top','bottom','left','right','top_left','top_right','bottom_left','bottom_right']],
      ['width_mode',['auto','full','custom','percent']],['width_percent',1,100,50],['width_px',100,1920,640],
      ['height_px',0,1200,0],['radius',0,120,14],
      ['border_width',0,16,0],['border_color','color','#dae3ec'],
      ['frame_background','color','#ffffff'],['padding',0,80,0],
      ['shadow',['none','soft','medium','strong']],['hover',['none','zoom','lift']],
      ['image_action',['auto','none','link','lightbox']],['caption_align',['left','center','right']],['caption_size',10,32,14],
      ['loading',['lazy','eager']],['decoding',['async','auto','sync']],
      ['fetch_priority',['auto','high','low']]
    ],
    callout: [
      ['card_style',['classic','minimal','outline','filled','soft']],['card_align',['inherit','left','center','right']],['card_min_height',0,800,0],['card_hover',['none','lift']],['icon_color','color','#286e7a'],['icon_size',12,100,36],['icon_background','color','#e6f2f0'],['icon_frame',['none','circle','rounded']],['link_color','color','#286e7a'],
      ['accent_type',['line','double','gradient']],['accent_side',['left','right','top','bottom','none']],
      ['accent_color','color',config.design?.accent || '#286e7a'],['accent_width',0,24,5],
      ['shadow',['none','soft','medium','strong']],['background_color','color','#ffffff'],
      ['border_color','color','#dbe3ec'],['border_width',0,10,1],['radius',0,80,20],
      ['padding',8,96,28],['title_color','color','#17243b'],['title_size',14,90,32],
      ['title_weight',['normal','medium','semibold','bold','heavy']],
      ['title_style',['normal','italic']],['title_decoration',['none','underline']],
      ['body_color','color','#17243b'],['body_size',10,48,16],
      ['body_weight',['normal','medium','semibold','bold']],
      ['body_style',['normal','italic']],['body_decoration',['none','underline']],
      ['image_position',['none','left','right','top','bottom']],['image_width',15,65,35],
      ['image_fit',['cover','contain']],['image_ratio',['original','square','four_three','wide','portrait']],
      ['image_radius',0,60,12],['gap',0,80,20]
    ],
    team: [
      ['direction',['vertical','horizontal']],
      ['style',['classic','cards','alternating','checkerboard']],
      ['columns',1,4,3],['photo_width',72,360,180],['gap',8,80,24],
      ['card_padding',0,64,20],['radius',0,60,16],
      ['accent_color','color',config.design?.accent || '#286e7a'],
      ['card_background','color','#ffffff'],
      ['shadow',['none','soft','medium']],
      ['title_size',11,36,14],['title_color','color','#65738a'],
      ['title_weight',['normal','medium','semibold','bold','heavy']],
      ['title_style',['normal','italic']],
      ['title_font',['inherit','sans','serif','monospace']]
    ],
    quote: [['font_size',12,72,28],['attribution_size',10,36,14],['quote_color','color','#17243b'],['attribution_color','color','#65738a'],['border_color','color','#65738a'],['border_width',0,12,3],['font_style',['normal','italic']]],
    stats: [['stats_style',['classic','minimal','band','cards','editorial']],['stats_align',['inherit','left','center','right']],['value_weight',['normal','medium','semibold','bold','heavy']],['value_family',['inherit','sans','serif','monospace']],['label_weight',['normal','medium','semibold','bold']],['label_family',['inherit','sans','serif','monospace']],['stats_divider',['none','line']],['divider_color','color','#dbe3ec'],['border_width',0,8,1],['border_color','color','#dbe3ec'],['radius',0,80,12],['shadow',['none','soft','medium']],['icon_color','color','#286e7a'],['icon_size',12,80,28],['mobile_columns',['one','two']],['value_color','color','#17243b'],['label_color','color','#65738a'],['card_background','color','#ffffff'],['value_size',16,120,48],['label_size',10,48,14],['columns',1,4,3],['gap',0,64,24],['padding',0,64,0]]
  };
  function applyAppearance(block, body) {
    for (const [key] of appearanceFields[block.type] || []) {
      const value = block.appearance?.[key];
      const variable = '--block-'+key.replaceAll('_','-');
      if (value === undefined) body.style.removeProperty(variable);
      else {
        const unit = key.startsWith('grid_') ? (['grid_first','grid_second','grid_third'].includes(key)?'fr':'') : (key.endsWith('_opacity') || key==='width_percent' || key==='line_height') ? '%' : typeof value === 'number' && key !== 'columns' ? 'px' : '';
        body.style.setProperty(variable, value + unit);
      }
    }
    if (block.type === 'image') {
      const a=block.appearance || {};
      Object.assign(body.dataset, {
        imageRatio:a.ratio || 'original',imageFit:a.fit || 'cover',
        imagePosition:a.position || 'center',imageWidth:a.width_mode || 'auto',
        imageShadow:a.shadow || 'none',imageHover:a.hover || 'none',
        captionAlign:a.caption_align || 'left',imageComposition:a.composition||'normal',imageLayer:a.image_layer||'normal',imageMobile:a.image_mobile||'reset',backplate:a.backplate||'none',imageShape:a.image_shape||'default'
      });
      body.style.setProperty('--block-image-rotation',(a.image_rotation??0)+'deg');
      const wrapper=body.closest('.builder-block');
      if(wrapper){wrapper.dataset.imageLayer=a.composition==='overlap'?(a.image_layer||'normal'):'normal';}
      if (a.height_px > 0) body.dataset.imageHeight='custom';
      else delete body.dataset.imageHeight;
    }
    if(block.type==='callout'){
      const a=block.appearance||{};
      Object.assign(body.dataset,{
        accentSide:a.accent_side||'left',accentType:a.accent_type||'line',calloutShadow:a.shadow||'none',
        titleWeight:a.title_weight||'bold',bodyWeight:a.body_weight||'normal',
        imageRatio:a.image_ratio||'four_three',cardStyle:a.card_style||'classic',cardAlign:a.card_align||'inherit',cardHover:a.card_hover||'none',cardIconFrame:a.icon_frame||'none'
      });
      const content=body.querySelector('.friperi-callout-inner');
      if(content){
        content.dataset.imagePosition=a.image_position||'none';
        const oldFrame=content.querySelector('.friperi-callout-media');
        if((a.image_position||'none')==='none' || !block.image_url)oldFrame?.remove();
        else if(!oldFrame){
          const frame=el('figure','friperi-callout-media');
          const img=el('img');img.src=block.image_url;img.alt=block.image_alt||'';
          img.loading='lazy';frame.append(img);content.prepend(frame);
        }
      }
    }
    body.dataset.buttonWidth = block.appearance?.width_mode || 'auto';
    body.dataset.statsColumns = block.appearance?.columns ?? '';
    if(block.type==='stats'){
      const a=block.appearance||{};
      for(const [key,def] of Object.entries({stats_style:'classic',stats_align:'inherit',value_weight:'bold',value_family:'inherit',label_weight:'normal',label_family:'inherit',stats_divider:'default',shadow:'default',mobile_columns:'one'}))body.dataset[key.replace(/_([a-z])/g,(_,v)=>v.toUpperCase())]=a[key]||def;
    }
    if(block.type==='team'){
      const settings=block.appearance||{};
      body.dataset.teamDirection=settings.direction||'vertical';
      body.dataset.teamStyle=settings.style||'classic';
      body.dataset.teamColumns=settings.columns||3;
      const preview=body.querySelector('.builder-team-preview');
      if(preview){
        Object.assign(preview.dataset,{
          teamDirection:settings.direction||'vertical',
          teamStyle:settings.style||'classic',
          teamColumns:settings.columns||3
        });
        preview.dataset.titleWeight=settings.title_weight||'normal';
        preview.dataset.titleStyle=settings.title_style||'normal';
        preview.dataset.titleFont=settings.title_font||'inherit';
        for(const [key,value,unit] of [
          ['title-size',settings.title_size||14,'px'],
          ['title-color',settings.title_color||'#65738a',''],
          ['photo-width',settings.photo_width||180,'px'],
          ['gap',settings.gap||24,'px'],
          ['card-padding',settings.card_padding??20,'px'],
          ['radius',settings.radius??16,'px'],
          ['card-background',settings.card_background||'#ffffff',''],
          ['accent-color',settings.accent_color||'#286e7a','']
        ])preview.style.setProperty('--block-'+key,value+unit);
      }
    }
    const appearance = block.appearance || {};
    if (block.type === 'list') {
      body.dataset.listFontFamily = appearance.font_family || '';
      body.dataset.listFontWeight = appearance.font_weight || '';
      body.dataset.listFontStyle = appearance.font_style || '';
    }
    if (block.type === 'heading') {
      body.toggleAttribute('data-heading-line-height',appearance.line_height !== undefined);
      body.toggleAttribute('data-heading-letter-spacing',appearance.letter_spacing !== undefined);
      body.toggleAttribute('data-heading-max-width',appearance.max_width !== undefined);
      body.dataset.headingFamily = appearance.font_family || 'inherit';
      body.dataset.headingStyle = appearance.font_style || 'normal';
      body.dataset.headingTransform = appearance.text_transform || 'none';
      body.dataset.headingWeight = appearance.font_weight || '';
      body.dataset.accent = appearance.accent_style || '';
      body.dataset.accentNewLine = appearance.accent_new_line || 'yes';
      body.dataset.accentFontWeight = appearance.accent_font_weight || '';
      body.dataset.accentFontStyle = appearance.accent_font_style || '';
      body.dataset.accentFontFamily = appearance.accent_font_family || '';
      body.toggleAttribute('data-heading-size', appearance.font_size !== undefined);
    }
    if (block.type === 'button' || block.type === 'icon_button') {
      body.dataset.buttonFontWeight = appearance.font_weight || '';
      body.dataset.variant = appearance.variant || 'solid';
      body.dataset.hoverEffect = appearance.hover_effect || (appearance.variant === 'plain' ? 'none' : 'color');
      const icon = body.querySelector('.builder-button-icon');
      if (icon) {
        const glyphs={arrow:'arrow-right',external:'box-arrow-up-right',
          'arrow-up-light':'arrow-up','arrow-up-heavy':'arrow-up-circle-fill',
          'arrow-down-light':'arrow-down','arrow-down-heavy':'arrow-down-circle-fill',
          'arrow-left-light':'arrow-left','arrow-left-heavy':'arrow-left-circle-fill',
          'arrow-right-light':'arrow-right','arrow-right-heavy':'arrow-right-circle-fill'};
        const name=glyphs[appearance.icon];
        icon.replaceChildren();icon.hidden=!name;
        if(name)icon.append(el('i','bi bi-'+name));
      }
    }
    if(block.type==='icon'){
      const glyph=body.querySelector('.friperi-standalone-icon i');
      if(glyph)glyph.className='bi bi-'+(block.icon_name||'star');
      body.dataset.iconBackground=appearance.background_mode||'none';
      body.dataset.iconShadow=appearance.shadow||'none';
    }
    if (block.type === 'section') {
      Object.assign(body.dataset, {
        layout:appearance.layout || 'stack', gridColumns:appearance.grid_columns||2, surface:appearance.surface || 'standard',
        heightMode:appearance.height_mode || 'auto',
        vertical:appearance.vertical_align || 'center', fit:appearance.background_fit || 'cover',
        position:appearance.background_position || 'center', edge:appearance.edge || 'flat', landingStyle:appearance.landing_style || 'none'
      });
      for(const [key,fallback] of [['grid_first',70],['grid_second',30],['grid_third',30]])body.style.setProperty('--block-'+key.replaceAll('_','-'),(appearance[key]??fallback)+'fr');
      body.style.setProperty('--block-grid-align',appearance.grid_align||'stretch');
      for(const device of ['tablet','mobile']){
        for(const key of ['layout','align','visibility'])body.dataset[device+key[0].toUpperCase()+key.slice(1)]=appearance[device+'_'+key]||'auto';
        for(const key of ['padding_x','padding_y','gap','min_height']){
          const name='--block-'+device+'-'+key.replaceAll('_','-');
          body.toggleAttribute('data-'+device+'-'+key.replaceAll('_','-'),appearance[device+'_'+key]!==undefined);
          if(appearance[device+'_'+key]===undefined)body.style.setProperty(name,'initial');
        }
      }
      const wrapper=body.closest('.builder-block');
      if(wrapper){
        wrapper.dataset.tabletVisibility=appearance.tablet_visibility||'show';
        wrapper.dataset.mobileVisibility=appearance.mobile_visibility||'show';
        wrapper.dataset.layerMode=appearance.layer_mode||'normal';
        wrapper.dataset.layerOrder=appearance.layer_order||'normal';
        wrapper.dataset.layerMobile=appearance.layer_mobile||'reset';
        for(const key of ['layer_overlap','layer_x','layer_y'])wrapper.style.setProperty('--block-'+key.replaceAll('_','-'),(appearance[key]??0)+'px');
      }
      body.style.setProperty('--block-surface-opacity',(appearance.surface_opacity??100)+'%');
      const currentArt = body.querySelector(':scope > .section-art');
      const pattern = appearance.svg_pattern || 'none';
      const artKey = block.svg_url || pattern;
      if (currentArt?.dataset.pattern !== artKey) {
        currentArt?.remove();
        let art=null;
        if(pattern!=='none' && block.svg_url){
          art=el('img','section-art section-art-saved');
          art.src=block.svg_url;art.alt='';
        }else if(pattern!=='none'){
          art=document.getElementById('builder-art-'+pattern)?.content.firstElementChild.cloneNode(true);
        }
        if(art){art.dataset.pattern=artKey;body.prepend(art);}
      }
      updateShapeDividers(body,appearance);
    }
  }
  function appearanceControls(block, body, definitions = appearanceFields[block.type]) {
    if (!definitions) return null;
    const panel=el('div','builder-style-controls builder-appearance-controls');
    const set = (key,value) => {
      block.appearance ||= {};
      if (value === undefined) delete block.appearance[key]; else block.appearance[key]=value;
      applyAppearance(block,body); change();
    };
    definitions.forEach(([key,kind,max,fallback]) => {
      const label=el('label','builder-select');
      label.dataset.setting=key;
      const imageLabels={
        ratio:'Aspect ratio',fit:'Image fitting',position:'Focal position',
        width_mode:'Image width',width_percent:'Image width',width_px:'Custom width',height_px:'Fixed height (0 = auto)',
        radius:'Corner radius',border_width:'Border width',border_color:'Border color',
        frame_background:'Frame background',padding:'Frame padding',shadow:'Shadow',
        hover:'Hover effect',image_action:'Click action',caption_align:'Caption alignment',
        caption_size:'Caption font size',loading:'Loading mode',decoding:'Decoding',
        fetch_priority:'Fetch priority',composition:'Composition mode',image_offset_x:'Horizontal offset',image_offset_y:'Vertical offset',image_rotation:'Rotation',image_layer:'Layer order',image_mobile:'On narrow screens',backplate:'Decorative backplate',backplate_color:'Backplate color',backplate_x:'Backplate X offset',backplate_y:'Backplate Y offset',backplate_radius:'Backplate radius',backplate_border:'Outline thickness',image_shape:'Image silhouette'
      };
      const teamLabels={title_size:'Title font size',title_color:'Title text color',title_weight:'Title font weight',title_style:'Title font style',title_font:'Title font family',direction:'Team direction',style:'Team style',columns:'Team columns',photo_width:'Photo width',gap:'Card gap',card_padding:'Card padding',radius:'Card corner radius',accent_color:'Accent color',card_background:'Card background',shadow:'Card shadow'};
      const iconLabels={icon_size:'Icon size',icon_color:'Icon color',background_mode:'Icon background',
        frame_size:'Frame size',frame_color:'Frame color',radius:'Corner radius',shadow:'Shadow',hover_effect:'Hover effect'};
      const explicitColorLabels={
        background_color:'Background color',overlay_color:'Overlay color',
        edge_color:'Section edge color',accent_color:'Highlight color',
        cell_background:'Cell background',cell_color:'Cell text color',
        header_background:'Table header background',header_color:'Table header text color',
        button_background:'Button background',button_text:'Button text color',
        button_hover:'Button hover background',button_hover_text:'Button hover text color',
        border_color:'Border color',frame_background:'Frame background color',
        icon_color:'Icon color',frame_color:'Icon frame color',
        title_color:'Title text color',body_color:'Body text color',
        line_color:'Divider color',text_color:'Text color'
      };
      const highlightLabels={font_family:'Font family',font_style:'Font style',line_height:'Line height',letter_spacing:'Letter spacing',text_transform:'Letter case',max_width:'Heading max width',accent_font_size:'Highlight font size',accent_font_weight:'Highlight font weight',accent_font_style:'Highlight font style',accent_font_family:'Highlight font family',accent_new_line:'Highlighted text position'};
      const statsLabels={stats_style:'Statistics layout',stats_align:'Item alignment',value_weight:'Value weight',value_family:'Value font',label_weight:'Label weight',label_family:'Label font',stats_divider:'Item dividers',divider_color:'Divider color',mobile_columns:'Mobile columns',radius:'Card radius',shadow:'Card shadow',icon_size:'Icon size',icon_color:'Icon color',border_width:'Card border width',border_color:'Card border color'};
      const cardLabels={card_style:'Card style',card_align:'Content alignment',card_min_height:'Minimum height',card_hover:'Hover effect',icon_frame:'Icon frame',icon_background:'Icon background',link_color:'Link color',icon_size:'Icon size'};
      const responsiveLabel=/^(tablet|mobile)_(.+)$/.exec(key);
      const responsiveLabels={layout:'Layout',padding_x:'Horizontal padding',padding_y:'Vertical padding',gap:'Content gap',min_height:'Minimum height',align:'Text alignment',visibility:'Visibility'};
      const labelText=(responsiveLabel?responsiveLabels[responsiveLabel[2]]:undefined) || (block.type==='callout'?cardLabels[key]:undefined) || (block.type==='stats'?statsLabels[key]:undefined) || ({edge:'Legacy bottom edge',edge_color:'Legacy edge color'}[key]) || ({shape:'Shape',height:'Height',color:'Color',secondary:'Second color',opacity:'Opacity',flip:'Flip horizontally'}[key.replace(/^edge_(top|bottom)_/,'')] && /^edge_(top|bottom)_/.test(key) ? ({shape:'Shape',height:'Height',color:'Color',secondary:'Second color',opacity:'Opacity',flip:'Flip horizontally'}[key.replace(/^edge_(top|bottom)_/,'')]) : undefined) || ({layer_mode:'Position mode',layer_overlap:'Overlap previous section',layer_x:'Horizontal offset',layer_y:'Vertical offset',layer_order:'Layer order',surface_opacity:'Background opacity',layer_mobile:'On narrow screens',grid_columns:'Columns',grid_first:'Column 1 weight',grid_second:'Column 2 weight',grid_third:'Column 3 weight',grid_align:'Column alignment'}[key]) || (block.type==='callout' ? ({accent_type:'Accent type',accent_side:'Accent side',accent_color:'Accent color',border_width:'Border width',image_width:'Image width'}[key]) : undefined) || highlightLabels[key] || (kind==='color'?(explicitColorLabels[key]||key.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase())):
        block.type==='team'?(teamLabels[key]||t(key)):
        ['icon','button'].includes(block.type)?(iconLabels[key]||t(key)):
        block.type==='image'?(imageLabels[key]||t(key)):(key==='landing_style'?'Landing appearance':key==='height_mode'?'Section height':t(key)));
      label.append(el('span','',labelText+(typeof kind === 'number' && key !== 'columns' && !key.startsWith('grid_') ? (key==='image_rotation'?' (°)':(key.endsWith('_opacity') || key==='width_percent' || key==='line_height') ? ' (%)' : ' (px)') : '')));
      let input;
      if(Array.isArray(kind)) {
        input=el('select'); input.add(new Option(key==='accent_new_line'?'Theme default — new line':t('theme_default'),''));
        const imageOptionLabels={
          original:'Original proportions',square:'Square (1:1)',four_three:'Landscape (4:3)',
          three_two:'Photo (3:2)',wide:'Widescreen (16:9)',portrait:'Portrait (3:4)',
          cinema:'Cinematic (21:9)',scale_down:'Scale down',top_left:'Top left',
          top_right:'Top right',bottom_left:'Bottom left',bottom_right:'Bottom right',
          auto:'Automatic',custom:'Custom pixels',percent:'Percentage',link:'Open URL',
          lightbox:'Open image lightbox',eager:'Eager (above the fold)',
          lazy:'Lazy (recommended)',high:'High',low:'Low'
        };
        const arrowLabels={
          'arrow-up-light':'Up Arrow — Light','arrow-up-heavy':'Up Arrow — Heavy',
          'arrow-down-light':'Down Arrow — Light','arrow-down-heavy':'Down Arrow — Heavy',
          'arrow-left-light':'Left Arrow — Light','arrow-left-heavy':'Left Arrow — Heavy',
          'arrow-right-light':'Right Arrow — Light','arrow-right-heavy':'Right Arrow — Heavy'
        };
        kind.forEach(value=>input.add(new Option(
          key==='card_style' ? ({classic:'Classic callout',minimal:'Minimal feature',outline:'Outlined card',filled:'Solid card',soft:'Soft card'}[value])
          : key==='card_hover' ? ({none:'None',lift:'Lift'}[value])
          : key==='stats_style' ? ({classic:'Classic (original)',minimal:'Minimal',band:'Statistics band',cards:'Statistics cards',editorial:'Editorial'}[value])
          : key==='mobile_columns' ? ({one:'One column',two:'Two columns'}[value])
          : key==='layer_mode' ? ({normal:'Normal flow',overlap:'Overlap / offset'}[value])
          : key==='layer_order' ? ({back:'Behind',normal:'Normal',front:'In front'}[value])
          : key==='layer_mobile' ? ({reset:'Reset offsets',keep:'Keep offsets'}[value])
          : key==='accent_type' ? ({line:'Classic line',double:'Double line',gradient:'Soft gradient'}[value]||value)
          : key==='font_weight' && ['button','icon_button'].includes(block.type) ? ({normal:'Normal',italic:'Italic',medium:'Medium',semibold:'SemiBold',semibold_italic:'SemiBold Italic',bold:'Bold',heavy:'Heavy'}[value]||value)
          : key==='icon' && arrowLabels[value] ? arrowLabels[value]
          : key==='variant' && value==='plain' ? 'Plain / No background'
          : key==='hover_effect' ? ({none:'None (static)',color:'Color change',lift:'Lift'}[value]||value)
          : block.type==='image'
            ? (imageOptionLabels[value] || value.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()))
            : key==='height_mode' ? ({auto:'Fit content',viewport:'Full screen',custom:'Custom height'}[value]||t('option_'+value))
            : key==='landing_style'
              ? ({none:'Standard',hero:'Branded Hero',intro:'Editorial Intro',features:'Feature Cards',showcase:'Product Showcase',steps:'Step Cards',contrast:'Highlight',closing:'Closing CTA'}[value]||value)
              : t('option_'+value),value)));
        input.value=block.appearance?.[key] ?? '';
        input.addEventListener('change',()=>set(key,input.value || undefined));
      } else {
        input=el('input');
        input.type=key==='accent_opacity'?'range':kind==='color'?'color':'number';
        if(kind==='color') input.value=block.appearance?.[key] || max;
        else { input.min=kind;input.max=max;input.step=1;input.placeholder=String(fallback);input.value=block.appearance?.[key] ?? (key==='accent_opacity'?100:''); }
        const percentage=key==='accent_opacity' ? el('output','builder-color-opacity-value',String(input.value)+'%') : null;
        input.addEventListener('input',()=>{
          if(input.value==='') set(key,undefined);
          else if(input.checkValidity()) set(key,kind==='color'?input.value:Number(input.value));
          if(percentage)percentage.textContent=String(input.value)+'%';
        });
        if(percentage)label.append(percentage);
      }
      label.append(input);panel.append(label);
    });
    panel.append(button(t('reset_appearance'), () => mutate(() => {
      if (!block.appearance) return;
      definitions.forEach(([key]) => { delete block.appearance[key]; });
    })));
    return panel;
  }
  function imageAppearanceControls(block,body) {
    const groups=[
      ['Size & crop', ['ratio','fit','position','width_mode','width_percent','width_px','height_px']],
      ['Frame & effects', ['radius','border_width','border_color','frame_background','padding','shadow','hover','image_shape']],
      ['Composition', ['composition','image_offset_x','image_offset_y','image_rotation','image_layer','image_mobile']],
      ['Decorative backplate', ['backplate','backplate_color','backplate_x','backplate_y','backplate_radius','backplate_border']],
      ['Caption', ['caption_align','caption_size']],
      ['Interaction & performance', ['image_action','loading','decoding','fetch_priority']]
    ];
    const wrapper=el('div','builder-image-appearance');
    for(const [title,names] of groups){
      const details=bindPanelState(block,'image:'+title,el('details','builder-image-panel'));
      const heading=el('summary','',title);
      const controls=appearanceControls(block,body,appearanceFields.image.filter(([name])=>names.includes(name)));
      details.append(heading,controls);wrapper.append(details);
    }
    return wrapper;
  }
  function calloutAppearanceControls(block,body) {
    const groups=[
      ['Card layout',['card_style','card_align','card_min_height','card_hover']],
      ['Icon & link',['icon_color','icon_size','icon_background','icon_frame','link_color']],
      ['Accent & frame',['accent_type','accent_side','accent_color','accent_width','shadow','background_color','border_color','border_width','radius','padding']],
      ['Heading typography',['title_color','title_size','title_weight','title_style','title_decoration']],
      ['Body typography',['body_color','body_size','body_weight','body_style','body_decoration']],
      ['Image layout',['image_position','image_width','image_fit','image_ratio','image_radius','gap']]
    ];
    const root=el('div','builder-callout-appearance');
    for(const [name,keys] of groups){
      const panel=bindPanelState(block,'callout:'+name,el('details','builder-image-panel'));
      panel.append(el('summary','',name),appearanceControls(block,body,appearanceFields.callout.filter(([key])=>keys.includes(key))));
      root.append(panel);
    }
    return root;
  }
  function syncCellStyles(block) {
    if(block.cell_styles) block.cell_styles=block.rows.map((row,r)=>row.map((_,c)=>block.cell_styles[r]?.[c] || {}));
  }
  function tableCellControls(block, table) {
    const panel=el('div','builder-style-controls builder-cell-controls');
    const hint=el('span','builder-help',t('cell_select_help')); panel.append(hint);
    let selectedCell=null;
    const inputs={};
    for(const [key,label,defaultColor] of [['background','cell_background','#ffffff'],['color','cell_color','#17243b']]) {
      const wrapper=el('label','builder-select'); wrapper.append(el('span','',t(label)));
      const input=el('input');input.type='color';input.value=defaultColor;input.disabled=true;
      input.addEventListener('input',()=>{
        if(!selectedCell) return;
        block.cell_styles ||= block.rows.map(row=>row.map(()=>({})));
        const r=selectedCell.parentElement.rowIndex,c=selectedCell.cellIndex;
        block.cell_styles[r][c][key]=input.value;
        selectedCell.style.setProperty(key==='background'?'background-color':'color',input.value);change();
      }); inputs[key]=input; wrapper.append(input);panel.append(wrapper);
    }
    const reset=button(t('reset_cell'),()=>{
      if(!selectedCell) return;
      if(block.cell_styles) block.cell_styles[selectedCell.parentElement.rowIndex][selectedCell.cellIndex]={};
      selectedCell.style.removeProperty('background-color');selectedCell.style.removeProperty('color');change();
    });reset.disabled=true;panel.append(reset);
    table.addEventListener('focusin',event=>{
      const cell=event.target.closest('td,th');if(!cell) return;
      selectedCell=cell;
      table.querySelectorAll('.is-active-cell').forEach(node=>node.classList.remove('is-active-cell'));cell.classList.add('is-active-cell');
      const r=cell.parentElement.rowIndex,c=cell.cellIndex;
      hint.textContent=t('selected_cell')+' '+(r+1)+' / '+(c+1);
      for(const [key,input] of Object.entries(inputs)) {input.disabled=false;input.value=block.cell_styles?.[r]?.[c]?.[key] || (key==='background'?'#ffffff':'#17243b');}
      reset.disabled=false;
    });
    return panel;
  }

  function sectionSvgGenerator(block, body) {
    const panel=el('details','builder-section-panel builder-svg-generator');
    panel.append(el('summary','','SVG background designer'));
    const preview=el('div','builder-svg-preview');
    const settings=el('div','builder-svg-controls builder-svg-controls-v2');
    const note=el('p','builder-help');
    note.setAttribute('role','status');
    const actions=el('div','builder-actions');
    const defaults={
      svg_pattern:'ribbons',svg_primary:config.design?.accent||'#7466ef',
      svg_secondary:config.design?.secondary||'#5ed8ce',
      svg_tertiary:'#f2c14e',svg_quaternary:'#a28bdd',
      svg_colors:2,svg_opacity:100,svg_placement:'full',
      svg_rotation:0,svg_scale:100,svg_frequency:3,
      svg_amplitude:45,svg_density:8,svg_stroke:3
    };
    const draft={...defaults,...block.appearance};
    if(draft.svg_pattern==='none')draft.svg_pattern='ribbons';
    const keys=Object.keys(defaults);
    const patternOptions=[
      ['ribbons','Abstract ribbons'],['waves','Layered waves'],['grid','Geometric grid'],
      ['dots','Dot field'],['orbits','Orbital geometry'],['topography','Topographic contours'],
      ['diagonals','Diagonal panels'],['mesh','Flowing mesh']
    ];
    let previewTimer=null,requestCounter=0,previousURL=null;
    const send=async(previewOnly)=>{
      const data=new FormData();
      data.set('editor_token',config.token);
      for(const key of keys)data.set(key,String(draft[key]));
      if(previewOnly)data.set('preview','1');
      const response=await fetch('/admin/section-svg',{method:'POST',body:data});
      if(previewOnly){
        if(!response.ok)throw Error('Preview unavailable');
        return URL.createObjectURL(await response.blob());
      }
      const result=await responseJSON(response);
      if(!response.ok||!result.url)throw Error(result.error||t('section_svg_error'));
      return result.url;
    };
    const redraw=()=>{
      const revision=++requestCounter;
      clearTimeout(previewTimer);
      note.textContent='Preview updates automatically. Generate & save to publish this design.';
      previewTimer=setTimeout(async()=>{
        try{
          const url=await send(true);
          if(revision!==requestCounter){URL.revokeObjectURL(url);return;}
          const img=el('img','builder-svg-preview-image');
          img.src=url;img.alt='Generated section background preview';
          preview.replaceChildren(img);
          if(previousURL)URL.revokeObjectURL(previousURL);
          previousURL=url;
        }catch(error){
          if(revision===requestCounter)note.textContent=error.message||'Preview failed';
        }
      },180);
    };
    const chooser=(label,key,items)=>{
      const wrap=el('label','builder-select'),input=el('select');
      wrap.append(el('span','',label));
      for(const [value,title] of items)input.add(new Option(title,String(value)));
      input.value=String(draft[key]);
      input.addEventListener('change',()=>{draft[key]=typeof defaults[key]==='number'?Number(input.value):input.value;refreshColors();redraw();});
      wrap.append(input);settings.append(wrap);return input;
    };
    const slider=(label,key,min,max,step=1)=>{
      const wrap=el('label','builder-select builder-svg-range');
      const title=el('span','',label),value=el('output','',String(draft[key]));
      const input=el('input');input.type='range';input.min=min;input.max=max;input.step=step;input.value=draft[key];
      input.addEventListener('input',()=>{draft[key]=Number(input.value);value.textContent=String(draft[key]);redraw();});
      wrap.append(title,value,input);settings.append(wrap);
    };
    chooser('Pattern','svg_pattern',patternOptions);
    chooser('Number of colors','svg_colors',[[2,'Two colors'],[3,'Three colors'],[4,'Four colors']]);
    chooser('Placement','svg_placement',[
      ['full','Full background'],['center','Center'],['left','Left'],['right','Right'],
      ['top','Top'],['bottom','Bottom'],['top_left','Top left'],['top_right','Top right'],
      ['bottom_left','Bottom left'],['bottom_right','Bottom right']
    ]);
    const colorRow=el('div','builder-svg-colors');
    const colorInputs=[];
    for(const [key,label] of [
      ['svg_primary','Color 1'],['svg_secondary','Color 2'],
      ['svg_tertiary','Color 3'],['svg_quaternary','Color 4']]){
      const wrap=el('label','builder-select'),input=el('input');
      input.type='color';input.value=draft[key];
      wrap.append(el('span','',label),input);
      input.addEventListener('input',()=>{draft[key]=input.value;redraw();});
      colorRow.append(wrap);colorInputs.push(wrap);
    }
    settings.append(colorRow);
    function refreshColors(){colorInputs.forEach((control,index)=>{control.hidden=index>=draft.svg_colors;});}
    slider('Opacity (%)','svg_opacity',0,100);
    slider('Scale (%)','svg_scale',25,220);
    slider('Rotation (degrees)','svg_rotation',-180,180);
    slider('Wave frequency / repetitions','svg_frequency',1,12);
    slider('Wave amplitude','svg_amplitude',5,120);
    slider('Grid / pattern density','svg_density',2,24);
    slider('Line / dot thickness','svg_stroke',1,12);
    const save=button(t('section_svg_save'),async()=>{
      busy++;updateStatus();note.textContent=t('section_svg_saving');
      try{
        const url=await send(false);
        checkpoint();
        block.svg_url=url;
        block.appearance={...block.appearance,...Object.fromEntries(keys.map(key=>[key,draft[key]]))};
        applyAppearance(block,body);checkpoint();
        remove.disabled=false;
        note.textContent='SVG saved. Publish the page to make it visible.';
      }catch(error){note.textContent=error.message||t('section_svg_error');}
      finally{busy--;updateStatus();}
    },'settings-primary');
    const remove=button(t('section_svg_remove'),()=>{
      checkpoint();delete block.svg_url;
      block.appearance={...block.appearance,svg_pattern:'none'};
      applyAppearance(block,body);checkpoint();remove.disabled=true;redraw();
    },'settings-secondary');
    remove.disabled=!block.appearance?.svg_pattern||block.appearance.svg_pattern==='none';
    actions.append(save,remove);
    actions.classList.add('builder-svg-actions');
    panel.append(actions,preview,settings,note);
    panel._refreshSvgPreview=redraw;
    refreshColors();
    panel.addEventListener('toggle',()=>{
      if(panel.open && panel.isConnected)redraw();
      if(!panel.open){clearTimeout(previewTimer);requestCounter++;}
    });
    return panel;
  }

  const advancedHeroes = new WeakSet();

  function heroContent(block) {
    if (block.type !== 'section' || block.children.length !== 2) return null;
    const [copy,image] = block.children;
    if (copy.type !== 'section' || image.type !== 'image' || copy.children.length !== 3) return null;
    const [heading,text,actions] = copy.children;
    if (heading.type !== 'heading' || text.type !== 'text' || actions.type !== 'section' ||
        actions.children.length !== 2 || actions.children.some(action=>action.type !== 'button')) return null;
    return {heading,text,image,actions:actions.children};
  }

  function editHero(hero) {
    const editor=el('div','builder-hero-editor');
    const group = label => {
      const panel=el('fieldset','builder-hero-group');
      panel.append(el('legend','',t(label))); editor.append(panel);
      return panel;
    };
    const copy=group('hero_copy_fields');
    const textLabel=el('span','builder-hero-label',t('text'));
    const description=editable('div',hero.text.html,t('text'),value=>{hero.text.html=value;},true);
    description.classList.add('builder-hero-description');
    copy.append(
      field(t('heading'),hero.heading.text,value=>{hero.heading.text=value;}),
      field(t('heading_accent'),hero.heading.accent,value=>{hero.heading.accent=value;}),
      textLabel,description
    );
    hero.actions.forEach((action,index)=>{
      const controls=group(index ? 'hero_secondary_button' : 'hero_primary_button');
      controls.append(field(t('hero_button_label'),action.text,value=>{action.text=value;}),
                      field(t('url'),action.url,value=>{action.url=value.trim();}));
    });
    const image=group('hero_visual');
    image.append(el('p','builder-help',t('hero_image_optional')));
    media(hero.image,image);
    return editor;
  }

  function sectionEditor(block, body, card, depth, hero) {
    if (safeURL(block.image, true)) {
      const image = el('img','section-image'); image.src = block.image; image.alt = '';
      body.append(image);
    }
    body.append(el('div','section-overlay'));
    body.append(document.getElementById('builder-section-edge').content.firstElementChild.cloneNode(true));
    const tools = el('div','builder-section-settings');
    const layout = bindPanelState(block,'section:layout',el('details','builder-section-panel'));
    layout.append(el('summary','',t('section_layout')), appearanceControls(block, body, sectionControls[0][1]));
    layout.append(field(t('section_anchor'),block.anchor,value=>{block.anchor=value.trim();}));
    const background = bindPanelState(block,'section:background',el('details','builder-section-panel'));
    background.append(el('summary','',t('section_background')), appearanceControls(block, body, sectionControls[1][1]));
    const mediaFields = el('div','builder-media-fields');
    const urlField = field(t('section_image'),block.image,value=>{block.image=value.trim();});
    urlField.querySelector('input').addEventListener('change',()=>{
      const image = body.querySelector(':scope > .section-image');
      const url = safeURL(block.image,true);
      if (!url) { image?.remove(); return; }
      const preview = image || el('img','section-image');
      preview.src=url; preview.alt='';
      if (!image) body.prepend(preview);
    });
    const uploadField=el('label','builder-field');
    const file=el('input'); file.type='file'; file.accept='image/png,image/jpeg,image/webp';
    file.addEventListener('change',()=>upload(file.files[0],{type:'image'},url=>{
      block.image=url; urlField.querySelector('input').value=url;
      urlField.querySelector('input').dispatchEvent(new Event('change'));
      checkpoint();
    }));
    uploadField.append(el('span','',t('upload')),file);
    mediaFields.append(urlField,uploadField,libraryButton(url=>{mutate(()=>{block.image=url;});}));
    const imagePanel = bindPanelState(block,'section:background-image',el('details','builder-section-panel'));
    imagePanel.append(el('summary','','Background image'),mediaFields);
    background.append(imagePanel);
    const generator = bindPanelState(block,'section:svg',sectionSvgGenerator(block,body));
    layout.classList.add('builder-section-layout-panel');
    background.classList.add('builder-section-background-panel');
    generator.classList.add('builder-section-svg-panel');
    background.append(generator);
    tools.append(layout,background);
    if (hero && !canvas.closest('.page-builder-refresh')) card.append(editHero(hero));
    // Section-level configuration belongs above the general block style row.
    card.insertBefore(tools,card.querySelector(':scope > .builder-style-controls'));
    const content = el('div','section-content builder-section-content');

    const addControls = el('div','builder-section-add-controls');
    const addLabel = el('label','builder-section-add-label');
    addLabel.append(el('span','','Add a block to this section'));
    const add = el('select','builder-section-add-select');
    add.setAttribute('aria-label','Block type to add to this section');
    add.add(new Option('Choose a block to add…',''));
    for (const kind of Object.keys(symbols)) {
      if (kind !== 'section') add.add(new Option(t(kind),kind));
    }
    const addSelectedBlock=()=>{
      if (!add.value) {add.focus();return;}
      const kind=add.value;add.value='';
      if (blockCount(blocks()) >= 80) return message(t('limit'),true);
      mutate(()=>block.children.push(newBlock(kind)));
    };
    add.addEventListener('keydown',event=>{
      if(event.key==='Enter'){event.preventDefault();addSelectedBlock();}
    });
    addLabel.append(add);
    addControls.append(addLabel);
    addControls.append(button('+ Add block',addSelectedBlock,'builder-section-add-button builder-add-selected-button'));
    // Section nesting is supported by the validator to a maximum depth of three.
    if (depth < 2) {
      const addSection = button('+ Add nested section',()=>{
        if (blockCount(blocks()) >= 80) return message(t('limit'),true);
        mutate(()=>block.children.push(newBlock('section')));
      },'builder-section-add-button');
      addControls.append(addSection);
    }
    if (hero && !canvas.closest('.page-builder-refresh')) {
      const advanced=el('details','builder-section-panel builder-hero-advanced');
      advanced.append(el('summary','',t('hero_advanced')),content,addControls);
      advanced.open=advancedHeroes.has(block);
      const syncMode=()=>{
        const editor=card.querySelector(':scope > .builder-hero-editor');
        editor.hidden=advanced.open;
        content.replaceChildren();
        if (advanced.open) {
          advancedHeroes.add(block);
          renderBlocks(block.children,content,depth+1);
        } else {
          advancedHeroes.delete(block);
          const updated=heroContent(block);
          if (updated) editor.replaceWith(editHero(updated));
        }
      };
      card.querySelector(':scope > .builder-hero-editor').hidden=advanced.open;
      if (advanced.open) renderBlocks(block.children,content,depth+1);
      advanced.addEventListener('toggle',syncMode);
      body.append(advanced);
    } else {
      renderBlocks(block.children,content,depth+1);
      body.append(content);
      // Outside the preview body: background artwork must not cover form controls.
      card.dataset.hasSectionToolbar='true';
      card._sectionAddControls=addControls;
    }
  }

  // All hues are derived from the current site's Design palette, not hard-coded
  // to a specific template. Avoid washed-out near-white swatches.
  const sectionPaletteRoles=[
    '--color-accent','--color-separator-1','--color-separator-2',
    '--color-separator-3','--color-nav','--color-nav-hover',
    '--color-accent-secondary','--color-feature-border','--color-feature-text'
  ];
  const parseHex=color=>{
    const match=/^#([0-9a-f]{6})$/i.exec(color);
    return match ? [0,2,4].map(i=>parseInt(match[1].slice(i,i+2),16)):null;
  };
  const sectionPalette=()=>{
    const values=sectionPaletteRoles
      .map(name=>canvas.style.getPropertyValue(name).trim())
      .filter(color=>parseHex(color));
    const unique=[];
    for(const color of values){
      const rgb=parseHex(color);
      const bright=rgb.reduce((sum,part)=>sum+part,0)/3;
      // Very pale swatches are backgrounds, not useful section identifiers.
      if(bright>217)continue;
      const distance=other=>Math.hypot(...rgb.map((part,i)=>part-parseHex(other)[i]));
      if(unique.every(other=>distance(other)>62))unique.push(color);
    }
    if(!unique.length)unique.push(config.design?.accent||'#286e7a');
    return unique;
  };
  const sectionColor=(index,depth)=>{
    const colors=sectionPalette();
    return colors[(index+depth*2)%colors.length];
  };

  const inspectorSettings=new WeakMap();
  let blockInspector=null;
  let inspectedBlock=null;
  let inspectedCard=null;
  const inspectorTabs=new WeakMap();
  const inspectorPages=new WeakMap();
  // Adapt existing selects, keeping their change handlers and stored values.
  function visualInspectorColors(root){
    const roles=[['Accent','--color-accent'],['Secondary','--color-accent-secondary'],['Navigation','--color-nav'],['Navigation hover','--color-nav-hover'],['Page background','--color-page-bg'],['Text','--color-feature-text'],['Separator 1','--color-separator-1'],['Separator 2','--color-separator-2'],['Separator 3','--color-separator-3']];
    const computed=getComputedStyle(canvas);
    const colors=roles.map(([name,key])=>[name,computed.getPropertyValue(key).trim()]).filter(([,color])=>parseHex(color));
    colors.push(['White','#ffffff'],['Black','#000000']);
    const unique=colors.filter((entry,i)=>colors.findIndex(other=>other[1].toLowerCase()===entry[1].toLowerCase())===i);
    for(const input of root.querySelectorAll('input[type=color]')){
      if(input.closest('.builder-color-tools'))continue;
      input.closest('label')?.classList.add('builder-color-field');
      const tools=el('div','builder-color-tools');
      const swatches=el('div','builder-theme-swatches');
      const name=input.closest('label')?.querySelector('span')?.textContent||'Color';
      swatches.setAttribute('role','group');swatches.setAttribute('aria-label',name+' — theme colors');
      const current=el('div','builder-color-current');
      const hex=el('output','builder-color-hex');
      const buttons=[];
      const sync=()=>{
        hex.textContent=input.value.toUpperCase();
        buttons.forEach(([value,node])=>node.setAttribute('aria-pressed',String(value.toLowerCase()===input.value.toLowerCase())));
      };
      for(const [label,value] of unique){
        const swatch=button('',()=>{
          if(input.disabled)return;
          input.value=value;
          input.dispatchEvent(new Event('input',{bubbles:true}));
          input.dispatchEvent(new Event('change',{bubbles:true}));
          sync();
        },'builder-theme-swatch');
        swatch.style.setProperty('--swatch-color',value);
        swatch.title=label+' '+value.toUpperCase();swatch.setAttribute('aria-label',swatch.title);
        buttons.push([value,swatch]);swatches.append(swatch);
      }
      // Move the original input only; its listeners and label remain intact.
      input.before(tools);current.append(input,hex);tools.append(current,swatches);
      input.addEventListener('input',sync);input.addEventListener('change',sync);sync();
    }
  }
  function visualInspectorSpacing(root){
    if(root.querySelector('.builder-spacing-diagram'))return;
    const fields=['padding_y','padding_x','gap','radius'].map(key=>root.querySelector('[data-setting="'+key+'"] input[type=number]'));
    if(fields.some(input=>!input))return;
    const [vertical,horizontal,gap,radius]=fields;
    const diagram=el('div','builder-spacing-diagram');
    const top=el('span','builder-spacing-top'),bottom=el('span','builder-spacing-bottom');
    const left=el('span','builder-spacing-left'),right=el('span','builder-spacing-right');
    const center=el('div','builder-spacing-content');
    center.append(el('span','','Content'),el('div','builder-spacing-sample'),el('small','builder-spacing-gap'));
    diagram.append(top,left,center,right,bottom);
    const read=input=>input.value===''?input.placeholder:input.value;
    const sync=()=>{
      top.textContent=bottom.textContent=read(vertical)+' px';
      left.textContent=right.textContent=read(horizontal)+' px';
      center.style.borderRadius=Math.min(22,Number(read(radius))||0)+'px';
      center.querySelector('.builder-spacing-gap').textContent='Gap: '+read(gap)+' px';
      center.querySelector('.builder-spacing-sample').style.gap=Math.min(24,Number(read(gap))||0)+'px';
    };
    center.querySelector('.builder-spacing-sample').append(el('span'),el('span'));
    for(const input of fields)input.addEventListener('input',sync);
    const grid=vertical.closest('.builder-style-controls');
    grid?.before(diagram);sync();
  }
  function visualInspectorChoices(root){
    const layoutNames={custom:'Custom grid',stack:'Single',two:'Two columns',split:'Wide right',reverse_split:'Wide left',three:'Three columns',six:'Six columns',actions:'Buttons'};
    const icons={left:'align-left',center:'align-center',right:'align-right',start:'align-top',end:'align-bottom'};
    const layoutTracks={custom:[7,3],stack:[1],two:[1,1],split:[2,3],reverse_split:[3,2],three:[1,1,1],six:[1,1,1,1,1,1],actions:[2,2]};
    for(const selectNode of root.querySelectorAll('select')){
      const field=selectNode.parentElement;
      if(selectNode.hidden||field.classList.contains('builder-visual-choice-field'))continue;
      const key=field.dataset.setting||'';
      const values=Array.from(selectNode.options).map(o=>o.value);
      const isAlign=key==='caption_align'||(!key&&values.join(',')==='left,center,right');
      const isLevel=!key&&values.join(',')==='h1,h2,h3';
      if(!isAlign&&!isLevel&&!/^edge_(top|bottom)_shape$/.test(key)&&!['layout','vertical_align','font_weight','accent_new_line','height_mode','surface','width_mode','variant','background_fit','fit'].includes(key))continue;
      if(values.length>(key==='layout'?9:8)||selectNode.multiple)continue;
      const wrapper=el('div','builder-visual-choice-field');
      if(field.dataset.setting)wrapper.dataset.setting=field.dataset.setting;
      wrapper.hidden=field.hidden;
      if(field.dataset.generalSetting)wrapper.dataset.generalSetting=field.dataset.generalSetting;
      const label=field.querySelector(':scope > span')?.textContent||'Options';
      wrapper.append(el('span','builder-visual-choice-label',label));
      const choices=el('div','builder-visual-choices'+(key==='layout'?' is-layout-choice':''));
      choices.setAttribute('role','group');choices.setAttribute('aria-label',label);
      const controls=[];
      const sync=()=>controls.forEach(([value,node])=>node.setAttribute('aria-pressed',String(selectNode.value===value)));
      for(const option of selectNode.options){
        const value=option.value;
        const title=key==='layout'&&layoutNames[value]?layoutNames[value]:option.textContent;
        const node=button('',()=>{
          if(selectNode.value===value)return;
          selectNode.value=value;sync();
          selectNode.dispatchEvent(new Event('change',{bubbles:true}));
        },'builder-visual-choice');
        node.title=title;node.setAttribute('aria-label',title);
        if(/^edge_(top|bottom)_shape$/.test(key)&&shapePaths[value]){
          const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
          svg.setAttribute('viewBox','0 0 1440 80');svg.setAttribute('preserveAspectRatio','none');svg.setAttribute('aria-hidden','true');
          svg.setAttribute('class','builder-shape-swatch');
          const bg=document.createElementNS(svg.namespaceURI,'rect');bg.setAttribute('width','1440');bg.setAttribute('height','80');bg.setAttribute('fill','#dce4ef');svg.append(bg);
          if(value==='double_wave'){const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d','M0 22C360 0 440 49 780 20S1200 0 1440 25V80H0Z');p.setAttribute('fill','#9f9ad8');svg.append(p);}
          const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',shapePaths[value]);path.setAttribute('fill','#5144c7');svg.append(path);
          if(key.includes('_top_'))svg.style.transform='scaleY(-1)';
          node.append(svg,el('span','',title));
        }else if(key==='layout'&&layoutTracks[value]){
          const diagram=el('span','builder-layout-diagram');
          diagram.setAttribute('aria-hidden','true');
          diagram.style.gridTemplateColumns=layoutTracks[value].map(n=>n+'fr').join(' ');
          for(const track of layoutTracks[value])diagram.append(el('span','builder-layout-cell'));
          if(value==='actions')diagram.classList.add('is-actions');
          node.append(diagram,el('span','',title));
        }else if(key==='variant'&&['plain','solid','outline','ghost','text_link','underlined'].includes(value)){
          const sample=el('span','builder-button-style-sample','Button');
          sample.dataset.variant=value;sample.setAttribute('aria-hidden','true');
          node.classList.add('builder-button-style-choice');
          node.append(sample,el('span','',title));
        }else if((isAlign||key==='vertical_align')&&icons[value]){
          const icon=el('i','bi bi-'+icons[value]);icon.setAttribute('aria-hidden','true');
          node.append(icon,el('span','',title));
        }else node.textContent=isLevel?value.toUpperCase():title;
        controls.push([value,node]);choices.append(node);
      }
      wrapper.append(choices);
      // Keep the native control for its existing listeners; expose only the visual buttons.
      selectNode.hidden=true;selectNode.tabIndex=-1;
      wrapper.append(selectNode);field.replaceWith(wrapper);sync();
    }
  }
  function collectInspectorSettings(block,card) {
    if(!canvas.closest('.page-builder-refresh') || !document.getElementById('builder-section-map'))return;
    const tabs={content:[],style:[],advanced:[]};
    const body=card.querySelector(':scope > .custom-block');
    const group=(tab,title,nodes)=>{
      if(!nodes.length)return;
      // The inspector already navigates between mutually exclusive settings pages.
      // A second disclosure adds clicks and hides the very controls the user chose.
      const panel=el('section','builder-inspector-group builder-inspector-direct');
      panel.dataset.groupTitle=title;
      panel.setAttribute('aria-label',title);
      panel.append(...nodes);
      tabs[tab].push(panel);
    };
    const direct=selector=>Array.from(card.querySelectorAll(selector));
    const inBody=selector=>body?Array.from(body.querySelectorAll(selector)):[];
    const section=card.querySelector(':scope > .builder-section-settings');
    if(section){
      const layout=section.querySelector('.builder-section-layout-panel');
      const anchor=layout?.querySelector(':scope > .builder-field');
      if(anchor)group('advanced','Section anchor',[anchor]);
      for(const detail of Array.from(section.children)){
        const title=detail.querySelector(':scope > summary')?.textContent||'Section settings';
        const nodes=Array.from(detail.children).filter(n=>n.tagName!=='SUMMARY');
        if(detail.classList.contains('builder-section-background-panel')){
          const nested=nodes.filter(n=>n.tagName==='DETAILS');
          const general=card.querySelector(':scope > .builder-style-controls:not(.builder-appearance-controls)');
          const tone=general?.querySelector('[data-general-setting="tone"]');
          const color=general?.querySelector('[data-general-setting="background"]');
          const colorControls=el('div','builder-style-controls builder-inspector-compact-fields');
          if(tone)colorControls.append(tone);
          if(color)colorControls.append(color);
          const textColor=general?.querySelector('[data-general-setting="foreground"]');
          if(textColor)colorControls.append(textColor);
          group('style','Background',[colorControls,...nodes.filter(n=>n.tagName!=='DETAILS')]);
          for(const item of nested){
            const name=item.querySelector(':scope > summary')?.textContent||'Background designer';
            // Keep SVG lifecycle intact; the background image only needs its fields.
            if(item.classList.contains('builder-svg-generator')){
              group('style',name,[item]);
              tabs.style.at(-1).classList.add('builder-inspector-svg-group');
            }else{
              group('style',name,Array.from(item.children).filter(n=>n.tagName!=='SUMMARY'));
            }
          }
        }else if(detail===layout){
          const controls=nodes.find(n=>n.classList.contains('builder-appearance-controls'));
          if(controls){
            for(const [name,keys] of [
              ['Layout',['layout','grid_columns','grid_first','grid_second','grid_third','grid_align','vertical_align']],
              ['Dimensions',['surface','height_mode','content_width','min_height']],
              ['Spacing',['padding_y','padding_x','gap','radius']]
            ]){
              const grid=el('div','builder-style-controls builder-inspector-compact-fields');
              for(const key of keys){
                const field=controls.querySelector('[data-setting="'+key+'"]');
                if(field)grid.append(field);
              }
              if(name==='Layout'){
                const presets=el('div','builder-custom-grid-presets');
                presets.append(el('span','','Column proportions'));
                for(const weights of [[50,50],[30,70],[70,30],[25,75],[75,25],[33,34,33],[25,50,25],[50,25,25]]){
                  const choice=button(weights.join(' / '),()=>mutate(()=>{block.appearance={...block.appearance,layout:'custom',grid_columns:weights.length,grid_first:weights[0],grid_second:weights[1],grid_third:weights[2]||30};}),'builder-tool');presets.append(choice);
                }
                const hint=el('p','builder-help','Weights are relative (70 / 30 gives 70% / 30%). Use nested Sections for independent column backgrounds and padding. Extra blocks wrap into new rows. Narrow sections stack automatically.');
                presets.append(hint);grid.append(presets);
                const refresh=()=>{const custom=block.appearance?.layout==='custom';grid.querySelectorAll('[data-setting^="grid_"]').forEach(node=>{node.hidden=!custom||(node.dataset.setting==='grid_third'&&block.appearance?.grid_columns!==3);});};
                grid.addEventListener('change',refresh);grid.addEventListener('input',refresh);refresh();
              }
              group('style',name,[grid]);
            }
            group('advanced','Reset layout',Array.from(controls.children));
          }
          group('style','Other layout settings',nodes.filter(n=>n!==controls));
        }else group('style',title,nodes);
      }
      for(const side of ['top','bottom']){
        const panel=appearanceControls(block,body,shapeControls(side));
        const prefix='edge_'+side+'_';
        const refresh=()=>{const shape=block.appearance?.[prefix+'shape']||'none';panel.querySelectorAll('[data-setting]').forEach(node=>{const key=node.dataset.setting.slice(prefix.length);node.hidden=key!=='shape'&&(shape==='none'||(key==='secondary'&&shape!=='double_wave'));});};
        panel.addEventListener('change',refresh);refresh();
        group('style',side==='top'?'Top shape divider':'Bottom shape divider',[panel]);
      }
      for(const device of ['tablet','mobile']){
        const responsive=appearanceControls(block,body,responsiveControls(device));
        group('style',device==='tablet'?'Tablet overrides':'Mobile overrides',[el('p','builder-help',device==='tablet'?'641–1024px viewport. Unset values retain the normal section layout.':'Up to 640px viewport. Unset values retain the normal responsive layout. Hidden sections remain editable in the builder.'),responsive]);
      }
      const layering=appearanceControls(block,body,layerControls);
      const refreshLayering=()=>{
        const active=block.appearance?.layer_mode==='overlap';
        layering.querySelectorAll('[data-setting]').forEach(node=>{
          const key=node.dataset.setting;
          node.hidden=!active&&['layer_overlap','layer_x','layer_y','layer_order','layer_mobile'].includes(key);
        });
      };
      layering.addEventListener('change',refreshLayering);refreshLayering();
      group('advanced','Position & layering',[layering,el('p','builder-help','Overlap moves this section toward the previous section. Offsets retain its normal layout space. Background opacity does not fade text. Narrow screens reset positioning by default.')]);
      section.remove();
    }
    const styles=card.querySelector(':scope > .builder-style-controls:not(.builder-appearance-controls)');
    if(styles && block.type==='heading'){
      const level=styles.lastElementChild;
      if(level)group('content','Heading level',[level]);
    }
    if(styles){styles.classList.add('builder-general-style');group('style','General style',[styles]);}
    const appearance=direct(':scope > .builder-appearance-controls, :scope > .builder-image-appearance, :scope > .builder-callout-appearance');
    const partitions=[
      ['Typography',/^(font_|line_height|letter_spacing|text_transform|max_width|title_(size|weight|style|font|decoration)|body_(size|weight|style|decoration)|value_size|label_size|attribution_size|caption_size)/],
      ['Highlight',/^accent_(color|opacity|style|new_line)$/],
      ['Colors',/color|background|button_hover/],
      ['Size & spacing',/width|height|padding|gap|radius|columns|size/],
      ['Effects & layout',/./]
    ];
    for(const panel of appearance){
      if(!panel.classList.contains('builder-appearance-controls')){
        for(const detail of Array.from(panel.children)){
          if(detail.tagName==='DETAILS'){
            const title=detail.querySelector(':scope > summary')?.textContent||'Appearance';
            const nodes=Array.from(detail.children).filter(n=>n.tagName!=='SUMMARY');
            group('style',title,nodes);
          }else group('style','Appearance',[detail]);
        }
        panel.remove();continue;
      }
      const labels=Array.from(panel.querySelectorAll(':scope > label[data-setting]'));
      const used=new Set();
      if(block.type==='heading'){
        const fields=labels.filter(n=>n.dataset.setting.startsWith('accent_'));
        const text=body.querySelector(':scope > .builder-field');
        if(text && fields.length){
          const grid=el('div','builder-style-controls builder-inspector-compact-fields');
          grid.append(...fields);fields.forEach(n=>used.add(n));
          const highlight=el('div','builder-highlight-settings');
          highlight.append(el('h4','','Highlighted text'),text,grid);
          group('content','Highlighted text',[highlight]);
        }
      }
      for(const [title,pattern] of partitions){
        const matches=labels.filter(n=>!used.has(n)&&pattern.test(n.dataset.setting));
        matches.forEach(n=>used.add(n));
        if(matches.length){
          const grid=el('div','builder-style-controls builder-inspector-compact-fields');
          grid.append(...matches);group('style',title,[grid]);
        }
      }
      const remaining=Array.from(panel.children);
      group('advanced','Reset appearance',remaining);panel.remove();
    }
    group('content','Text formatting',direct(':scope > .builder-rich-toolbar'));
    group('content','Inline images',direct(':scope > .builder-inline-images'));
    if(block.type==='callout'){group('content','Feature icon & link',direct(':scope > .builder-callout-feature-fields'));group('content','Image',direct(':scope > .builder-callout-media-fields'));}
    group('content','Chart data & settings',inBody(':scope > .builder-chart-controls'));
    group('content','Content settings',inBody(':scope > .builder-field, :scope > .builder-select, :scope > .builder-media-fields, :scope > .builder-image-link-settings, :scope > .builder-callout-media-fields, :scope > .builder-team-grid, :scope > .builder-ordered, :scope > .builder-table-tools, :scope > .builder-legacy-source'));
    group('style','Divider settings',inBody(':scope > .builder-divider-controls'));
    group('style','Table cells',inBody(':scope > .builder-cell-controls'));
    if(body && block.type==='legacy_html'){const preview=el('div','builder-legacy-preview','HTML block — edit source in Content.');body.append(preview);}
    group('content','Add to section',direct(':scope > .builder-section-add-controls'));
    if(body && ['list','table','team','stats','faq'].includes(block.type))group('content','Manage items',inBody(':scope > button'));
    // Keep editable text on the canvas, with formatting and configuration in the inspector.
    const actions=card.querySelector(':scope > .builder-block-header > .builder-block-actions');
    if(actions) {
      const advanced=el('div','builder-inspector-actions');
      const originalActions=Array.from(actions.children);
      advanced.append(...originalActions);
      // Keep the same handlers and disabled states accessible from the canvas.
      originalActions.forEach(original=>{
        const label=original.textContent;
        const shortcut=button(label,event=>{
          event.stopPropagation();
          if(!original.disabled)original.click();
        },'builder-tool builder-canvas-action');
        shortcut.disabled=original.disabled;
        shortcut.title=original.title||label;
        shortcut.setAttribute('aria-label',original.getAttribute('aria-label')||original.title||label);
        if(original.classList.contains('builder-danger') || label===t('remove'))shortcut.classList.add('builder-canvas-remove');
        actions.append(shortcut);
      });
      advanced.append(button('Rename block',()=>{
        const name=card.querySelector(':scope > .builder-block-header .builder-block-name');
        name?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
      }));
      group('advanced','Block management',[advanced]);
    }
    inspectorSettings.set(block,tabs);
  }
  // Inspector presentation is local UI state, never part of a page document.
  const inspectorStorageKey='friperi.inspector.v1';
  let inspectorView={mode:'docked',x:null,y:null,width:480,height:620};
  try{
    const saved=JSON.parse(localStorage.getItem(inspectorStorageKey)||'null');
    if(saved&&['docked','floating','expanded'].includes(saved.mode)){
      inspectorView.mode=saved.mode;
      for(const key of ['x','y','width','height'])if(typeof saved[key]==='number'&&Number.isFinite(saved[key]))inspectorView[key]=saved[key];
    }
  }catch(_){}
  function saveInspectorView(){try{localStorage.setItem(inspectorStorageKey,JSON.stringify(inspectorView));}catch(_){}}
  function positionInspector(){
    if(!blockInspector)return;
    const margin=12,availableWidth=Math.max(1,window.innerWidth-2*margin),availableHeight=Math.max(1,window.innerHeight-2*margin);
    const expanded=inspectorView.mode==='expanded';
    const w=Math.min(availableWidth,expanded?Math.min(880,Math.round(window.innerWidth*.64)):Math.max(300,inspectorView.width));
    const h=Math.min(availableHeight,expanded?Math.max(300,Math.round(window.innerHeight*.85)):Math.max(260,inspectorView.height));
    const x=Math.max(margin,Math.min(window.innerWidth-w-margin,inspectorView.x??(window.innerWidth-w-margin)));
    const y=Math.max(margin,Math.min(window.innerHeight-h-margin,inspectorView.y??72));
    Object.entries({width:w,height:h,left:x,top:y}).forEach(([key,value])=>blockInspector.style.setProperty('--inspector-'+key,value+'px'));
  }
  function setInspectorMode(mode){
    inspectorView.mode=mode;
    const shell=blockInspector.parentElement;
    shell.dataset.inspectorMode=mode;
    blockInspector.dataset.inspectorMode=mode;
    positionInspector();
    blockInspector.querySelectorAll('[data-inspector-mode-choice]').forEach(node=>node.setAttribute('aria-pressed',String(node.dataset.inspectorModeChoice===mode)));
    saveInspectorView();
  }
  function inspectorModeControls(title){
    const modes=el('div','builder-inspector-mode-controls');
    for(const [mode,label,symbol] of [['docked','Dock to sidebar','▥'],['floating','Float inspector','▣'],['expanded','Expand inspector','⛶']]){
      const control=button(symbol,()=>setInspectorMode(mode),'builder-inspector-mode-button');
      control.title=label;control.setAttribute('aria-label',label);control.dataset.inspectorModeChoice=mode;
      control.setAttribute('aria-pressed',String(inspectorView.mode===mode));modes.append(control);
    }
    title.append(modes);
    const grip=el('span','builder-inspector-drag-handle','⠿');
    grip.title='Drag to move the floating inspector';grip.setAttribute('aria-hidden','true');
    title.prepend(grip);
    title.addEventListener('pointerdown',event=>{
      if(inspectorView.mode==='docked'||event.button!==0||event.target.closest('button,input,select,textarea,a'))return;
      event.preventDefault();
      const bounds=blockInspector.getBoundingClientRect(),sx=event.clientX,sy=event.clientY;
      title.setPointerCapture(event.pointerId);
      const move=e=>{inspectorView.x=bounds.left+e.clientX-sx;inspectorView.y=bounds.top+e.clientY-sy;positionInspector();};
      const finish=()=>{title.removeEventListener('pointermove',move);title.removeEventListener('lostpointercapture',finish);saveInspectorView();};
      title.addEventListener('pointermove',move);title.addEventListener('lostpointercapture',finish);
    });
  }
  function inspectorResizeHandle(){
    const handle=button('◢',()=>{},'builder-inspector-resize');
    handle.title='Resize floating inspector (arrow keys)';handle.setAttribute('aria-label',handle.title);
    handle.addEventListener('keydown',event=>{
      if(inspectorView.mode!=='floating'||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();
      const b=blockInspector.getBoundingClientRect();
      inspectorView.width=b.width+({ArrowLeft:-20,ArrowRight:20}[event.key]||0);
      inspectorView.height=b.height+({ArrowUp:-20,ArrowDown:20}[event.key]||0);
      positionInspector();saveInspectorView();
    });
    handle.addEventListener('pointerdown',event=>{
      if(inspectorView.mode!=='floating'||event.button!==0)return;
      event.preventDefault();handle.setPointerCapture(event.pointerId);
      const b=blockInspector.getBoundingClientRect(),sx=event.clientX,sy=event.clientY;
      const move=e=>{inspectorView.width=Math.max(300,b.width+e.clientX-sx);inspectorView.height=Math.max(260,b.height+e.clientY-sy);positionInspector();};
      const finish=()=>{handle.removeEventListener('pointermove',move);handle.removeEventListener('lostpointercapture',finish);saveInspectorView();};
      handle.addEventListener('pointermove',move);handle.addEventListener('lostpointercapture',finish);
    });
    return handle;
  }
  function updateBlockInspector(block){
    if(!blockInspector)return;
    const card=block&&structureCards.get(block);
    if(!card || !canvas.contains(card))block=null;
    if(inspectedBlock===block && inspectedCard===card && blockInspector.childElementCount)return;
    inspectedBlock=block;inspectedCard=card;
    const title=el('div','builder-inspector-titlebar');
    title.append(el('h3','builder-inspector-heading','Block Inspector'));
    const close=button('›',()=>{
      const toggle=blockInspector.parentElement.querySelector(':scope > .builder-inspector-toggle');
      toggle?.click();toggle?.focus();
    },'builder-structure-close builder-inspector-close');
    close.title='Hide Block Inspector';close.setAttribute('aria-label',close.title);
    inspectorModeControls(title);
    title.append(close);
    blockInspector.replaceChildren(title,inspectorResizeHandle());
    if(!block){
      blockInspector.append(el('p','builder-inspector-empty','Select a block on the canvas or in Page Structure to edit its settings.'));
      return;
    }
    blockInspector.append(el('p','builder-inspector-name',t(block.type)+(block.editor_name?' — '+block.editor_name:'')));
    const tabs=inspectorSettings.get(block)||{content:[],style:[],advanced:[]};
    const bar=el('div','builder-inspector-tabs');
    bar.setAttribute('role','tablist');bar.setAttribute('aria-label','Block settings');
    const content=el('div','builder-inspector-tab-content');
    const buttons=[];
    function activate(key,focus=false){
      inspectorTabs.set(block,key);
      buttons.forEach(([id,node])=>{
        node.setAttribute('aria-selected',String(id===key));
        node.tabIndex=id===key?0:-1;
        if(id===key){content.setAttribute('aria-labelledby',node.id);if(focus)node.focus();}
      });
      content.replaceChildren();
      const groups=tabs[key];
      if(groups.length){
        const menu=el('div','builder-inspector-pages');
        if(block.type==='section' && key==='style' && groups.length===7)menu.classList.add('builder-inspector-seven');
        const stage=el('div','builder-inspector-stage');
        let state=inspectorPages.get(block);
        if(!state){state={};inspectorPages.set(block,state);}
        const show=index=>{
          state[key]=index;
          Array.from(menu.children).forEach((node,i)=>node.setAttribute('aria-pressed',String(i===index)));
          const panel=groups[index];
          stage.replaceChildren(panel);
          if(panel.classList.contains('builder-inspector-svg-group')){
            const generator=panel.querySelector('.builder-svg-generator');
            if(generator){generator.open=true;generator._refreshSvgPreview?.();}
          }
          visualInspectorChoices(panel);
          visualInspectorColors(panel);
          visualInspectorSpacing(panel);
          if(block.type==='section'){
            const refresh=()=>{
              const mode=block.appearance?.height_mode;
              const height=panel.querySelector('[data-setting="min_height"]');
              if(height)height.hidden=mode!=='custom' && !Number(block.appearance?.min_height);
            };
            refresh();
            panel.onchange=refresh;
          }
          if(block.type==='image'){
            const refreshImageWidth=()=>{
              const mode=block.appearance?.width_mode||'auto';
              for(const [key,show] of [['width_px',mode==='custom'],['width_percent',mode==='percent']]){
                const node=panel.querySelector('[data-setting="'+key+'"]');if(node)node.hidden=!show;
              }
            };
            refreshImageWidth();panel.addEventListener('change',refreshImageWidth);
          }
          stage.scrollTop=0;
        };
        groups.forEach((panel,index)=>{
          const name=panel.dataset.groupTitle||'Settings';
          const item=button('',()=>show(index),'builder-inspector-page');
          const iconMap={
            'Layout':'grid-3x3-gap','Dimensions':'aspect-ratio','Spacing':'bounding-box',
            'Background':'palette','Background image':'image','SVG background designer':'bezier2',
            'General style':'sliders','Typography':'type','Highlight':'highlighter',
            'Colors':'palette','Size & spacing':'arrows-angle-expand','Effects & layout':'stars',
            'Content settings':'pencil-square','Text formatting':'text-paragraph',
            'Size & crop':'aspect-ratio','Frame & effects':'bounding-box','Caption':'card-text','Interaction & performance':'speedometer2','Heading level':'type-h1','Block management':'gear','Add to section':'plus-square',
            'Reset layout':'arrow-counterclockwise','Reset appearance':'arrow-counterclockwise'
          };
          const icon=el('i','bi bi-'+(iconMap[name]||'sliders'));icon.setAttribute('aria-hidden','true');
          item.append(icon,el('span','',name));item.title=name;
          menu.append(item);
        });
        // Heading content has just two small fields: display both directly.
        // Preserve the same input nodes and their event listeners.
        if(key==='content' && ((block.type==='heading' &&
           groups.every(panel=>['Heading level','Content settings','Highlighted text'].includes(panel.dataset.groupTitle))) ||
           (['list','stats'].includes(block.type) && groups.every(panel=>['Content settings','Manage items'].includes(panel.dataset.groupTitle))))){
          stage.classList.add(['list','stats'].includes(block.type)?'builder-inspector-list-content':'builder-inspector-heading-content');
          stage.append(...groups);
          groups.forEach(panel=>{
            visualInspectorChoices(panel);
            visualInspectorColors(panel);
            visualInspectorSpacing(panel);
          });
          content.append(stage);
        }else{
          if(groups.length>1)content.append(menu);
          content.append(stage);
          show(Math.min(state[key]||0,groups.length-1));
        }
      }
      if(!tabs[key].length)content.append(el('p','builder-inspector-empty',key==='content'?'Edit the content directly on the canvas.':'No additional settings for this block.'));
    }
    content.id='builder-inspector-tab-content';content.setAttribute('role','tabpanel');
    for(const key of ['content','style','advanced']){
      const node=button(key[0].toUpperCase()+key.slice(1),()=>activate(key),'builder-inspector-tab');
      node.id='builder-inspector-tab-'+key;node.setAttribute('role','tab');node.setAttribute('aria-controls',content.id);
      node.addEventListener('keydown',event=>{
        const keys=['content','style','advanced'];
        let next=keys.indexOf(key);
        if(event.key==='ArrowRight')next=(next+1)%3;
        else if(event.key==='ArrowLeft')next=(next+2)%3;
        else if(event.key==='Home')next=0;
        else if(event.key==='End')next=2;
        else return;
        event.preventDefault();activate(keys[next],true);
      });
      buttons.push([key,node]);bar.append(node);
    }
    blockInspector.append(bar,content);
    activate(inspectorTabs.get(block)||'content');
    blockInspector.scrollTop=0;
  }
  const structureCards=new WeakMap();
  const structureRows=new WeakMap();
  let activeStructureBlock=null;
  function highlightStructure(block){
    activeStructureBlock=block;
    canvas.querySelectorAll('.is-structure-selected').forEach(node=>node.classList.remove('is-structure-selected'));
    document.querySelectorAll('#builder-section-map .is-active').forEach(node=>{node.classList.remove('is-active');node.setAttribute('aria-pressed','false');});
    updateBlockInspector(block);
    if(!block)return;
    structureCards.get(block)?.classList.add('is-structure-selected');
    const row=structureRows.get(block);
    if(row){row.classList.add('is-active');row.setAttribute('aria-pressed','true');}
  }
  let structureDrag=null;
  function renderStructureMap(){
    const nav=document.getElementById('builder-section-map');
    const count=document.getElementById('builder-structure-count');
    if(count)count.textContent=blocks().filter(b=>b.type==='section').length+' sections · '+blockCount(blocks())+' blocks';
    if(!nav)return;
    if(!nav.parentElement.classList.contains('builder-tree-workspace')){
      const shell=el('div','builder-tree-workspace');
      nav.before(shell);shell.append(nav,canvas);
    }
    if(canvas.closest('.page-builder-refresh') && !blockInspector){
      blockInspector=el('aside','builder-block-inspector');
      blockInspector.setAttribute('aria-label','Block Inspector');
      nav.parentElement.classList.add('has-block-inspector');
      blockInspector.id='builder-block-inspector';
      const shell=nav.parentElement;
      const toggle=button('Block Inspector',()=>{
        const collapsed=shell.classList.toggle('is-inspector-hidden');
        toggle.setAttribute('aria-expanded',String(!collapsed));
        toggle.title=collapsed?'Show Block Inspector':'Hide Block Inspector';
        blockInspector.hidden=collapsed;
        if(!collapsed)blockInspector.querySelector('.builder-inspector-close')?.focus();
      },'builder-inspector-toggle');
      toggle.setAttribute('aria-controls',blockInspector.id);
      toggle.setAttribute('aria-expanded','true');
      toggle.title='Hide Block Inspector';
      shell.append(blockInspector,toggle);
      setInspectorMode(inspectorView.mode);
      window.addEventListener('resize',positionInspector);
      blockInspector.addEventListener('keydown',event=>{
        if(event.key==='Escape'&&inspectorView.mode!=='docked'&&!event.defaultPrevented){event.stopPropagation();toggle.click();toggle.focus();}
      });
    }
    const shell=nav.parentElement;
    if(canvas.closest('.page-builder-refresh') && !shell.querySelector(':scope > .builder-structure-toggle')){
      const toggle=button('Page Structure',()=>{
        const collapsed=shell.classList.toggle('is-structure-hidden');
        toggle.setAttribute('aria-expanded',String(!collapsed));
        toggle.title=collapsed?'Show Page Structure':'Hide Page Structure';
        nav.hidden=collapsed;
      },'builder-structure-toggle');
      toggle.setAttribute('aria-controls',nav.id);
      toggle.setAttribute('aria-expanded','true');
      toggle.title='Hide Page Structure';
      shell.prepend(toggle);
      shell.classList.add('has-structure-toggle');
    }
    nav.replaceChildren(el('strong','builder-tree-title','Page Structure'),
      el('p','builder-tree-help','Drag to reorder. Move right to nest, left to unnest.'));
    if(shell.classList.contains('has-structure-toggle')){
      const close=button('‹',()=>{
        shell.querySelector(':scope > .builder-structure-toggle').click();
        shell.querySelector(':scope > .builder-structure-toggle').focus();
      },'builder-structure-close');
      close.title='Hide Page Structure';close.setAttribute('aria-label','Hide Page Structure');
      nav.prepend(close);
    }
    const rows=[];
    function flatten(items,depth=0,parents=[]){
      items.forEach((block,index)=>{
        rows.push({block,items,index,depth,parents});
        if(block.type==='section')flatten(block.children,depth+1,[...parents,block]);
      });
    }
    flatten(blocks());
    const list=el('div','builder-tree-list');nav.append(list);
    const marker=el('div','builder-tree-marker');
    const sectionHeight=b=>b.type==='section'?1+Math.max(0,...b.children.map(sectionHeight)):0;
    function destination(event){
      if(!structureDrag)return null;
      const source=structureDrag.row;
      const visible=rows.filter(r=>r.block!==source.block&&!r.parents.includes(source.block));
      const elements=visible.map(r=>r.node);
      let slot=elements.findIndex(node=>event.clientY<node.getBoundingClientRect().top+node.getBoundingClientRect().height/2);
      if(slot<0)slot=visible.length;
      const prev=visible[slot-1],next=visible[slot];
      const desired=Math.max(0,Math.round((event.clientX-list.getBoundingClientRect().left-12)/18));
      const max=prev?prev.depth+(prev.block.type==='section'?1:0):0;
      const depth=Math.min(desired,max,3-sectionHeight(source.block));
      // Do not split an existing subtree by inserting above its deeper child.
      if(next&&next.depth>depth)return null;
      let items=blocks(),index=items.length,parents=[];
      if(depth){
        const parent=prev&&[...prev.parents,prev.block].filter(b=>b.type==='section')[depth-1];
        if(!parent||parent===source.block)return null;
        items=parent.children;
        parents=prev.parents.slice(0,depth-1).concat(parent);
        index=items.length;
      }
      if(next&&next.items===items)index=items.indexOf(next.block);
      return {items,index,parents,depth,next};
    }
    rows.forEach(row=>{
      const block=row.block;
      const name=block.editor_name||(block.type==='section'?'Section':t(block.type));
      const node=button('',()=>{
        row.parents.forEach(b=>collapsedBlocks.delete(b));
        collapsedBlocks.delete(block);
        selected=blocks().indexOf(row.parents[0]||block);
        activeStructureBlock=block;
        render();
        const target=structureCards.get(block);
        if(target)target.scrollIntoView({behavior:'smooth',block:'start'});
      },'builder-tree-row');
      structureRows.set(block,node);node.setAttribute('aria-pressed','false');
      row.node=node;node.draggable=true;node.style.marginLeft=(row.depth*18)+'px';
      node.dataset.section=String(block.type==='section');
      node.append(el('span','builder-tree-grip','⠿'),el('span','builder-tree-label',String(row.index+1).padStart(2,'0')+' · '+name));
      node.title=name;
      node.addEventListener('dragstart',event=>{
        structureDrag={row};event.dataTransfer.effectAllowed='move';
        event.dataTransfer.setData('text/plain',name);node.classList.add('is-dragging');
      });
      node.addEventListener('dragend',()=>{structureDrag=null;marker.remove();node.classList.remove('is-dragging');});
      list.append(node);
    });
    if(!rows.some(row=>row.block===activeStructureBlock))activeStructureBlock=blocks()[selected]||null;
    highlightStructure(activeStructureBlock);
    list.addEventListener('dragover',event=>{
      if(!structureDrag)return;
      event.preventDefault();const dest=destination(event);
      marker.remove();event.dataTransfer.dropEffect=dest?'move':'none';
      if(dest){marker.style.marginLeft=(dest.depth*18)+'px';list.insertBefore(marker,dest.next?.node||null);}
    });
    list.addEventListener('drop',event=>{
      if(!structureDrag)return;
      event.preventDefault();const dest=destination(event),source=structureDrag.row;
      structureDrag=null;marker.remove();source.node.classList.remove('is-dragging');
      if(!dest)return;
      mutate(()=>{
        const old=source.items.indexOf(source.block);
        if(old<0)return;
        source.items.splice(old,1);
        dest.items.splice(dest.index-(dest.items===source.items&&old<dest.index?1:0),0,source.block);
        dest.parents.forEach(b=>collapsedBlocks.delete(b));
        selected=blocks().indexOf(dest.parents[0]||source.block);
        activeStructureBlock=source.block;
      });
    });
  }

  function render() {
    if(blockInspector){blockInspector.replaceChildren();inspectedBlock=null;inspectedCard=null;}
    canvas.classList.toggle('is-visual-canvas',Boolean(canvas.closest('.page-builder-refresh') && document.getElementById('builder-section-map')));
    canvas.querySelectorAll('.builder-block').forEach(card=>card._resizeObserver?.disconnect());
    canvas.replaceChildren();
    if (!blocks().length) { const empty = el('div','builder-empty');empty.append(el('span','builder-block-symbol','＋'),el('h2','',t('empty')),el('p','',t('add_help')));canvas.append(empty); }
    renderBlocks(blocks(),canvas,0);
    renderStructureMap();
    updateStatus();
    updateCollapseAll();
  }

  // Move the original block object, preserving its complete subtree and editor state.
  function moveDestinations(block, source) {
    const result=[];
    const height=item=>item.type==='section'
      ? 1+Math.max(0,...(item.children||[]).filter(child=>child.type==='section').map(height))
      : 0;
    const sectionHeight=height(block);
    if(source!==blocks())result.push({items:blocks(),label:'Page root',ancestors:[]});
    function visit(items, path=[], ancestors=[]) {
      items.forEach((item,index)=>{
        if(item===block || item.type!=='section')return;
        const nextPath=[...path,String(index+1).padStart(2,'0')+' / '+(item.editor_name||'Section')];
        const nextAncestors=[...ancestors,item];
        if(item.children!==source && nextAncestors.length+sectionHeight<=3)
          result.push({items:item.children,label:nextPath.join(' › '),ancestors:nextAncestors});
        visit(item.children,nextPath,nextAncestors);
      });
    }
    visit(blocks());
    return result;
  }

  function moveToSection(block, source) {
    const destinations=moveDestinations(block,source);
    const dialog=el('dialog','builder-move-dialog');
    const form=el('form');form.method='dialog';
    form.append(el('h3','','Move to section'),el('p','','Choose a destination. The block will be appended at the end.'));
    const picker=el('select');picker.setAttribute('aria-label','Destination section');
    destinations.forEach((destination,index)=>{
      const option=el('option','',destination.label);option.value=String(index);picker.append(option);
    });
    const controls=el('div','builder-block-actions');
    controls.append(button('Cancel',()=>dialog.close()),button('Move',()=>{
      const destination=destinations[Number(picker.value)];
      const index=source.indexOf(block);
      if(!destination || index<0)return;
      dialog.close();
      mutate(()=>{
        source.splice(index,1);
        destination.items.push(block);
        destination.ancestors.forEach(item=>collapsedBlocks.delete(item));
        selected=destination.ancestors.length?blocks().indexOf(destination.ancestors[0]):blocks().indexOf(block);
        activeStructureBlock=block;
      });
    }));
    form.append(picker,controls);dialog.append(form);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);dialog.showModal();picker.focus();
  }

  // Canvas drag uses the same block objects and undo checkpoints as tree moves.
  let canvasDrag=null;
  const canvasLocations=new WeakMap();
  function clearCanvasDrop(){
    canvas.querySelectorAll('[data-canvas-drop]').forEach(node=>delete node.dataset.canvasDrop);
  }
  function finishCanvasDrag(){
    clearCanvasDrop();
    canvas.classList.remove('is-canvas-dragging');
    canvasDrag?.card?.classList.remove('is-canvas-drag-source');
    canvasDrag?.palette?.classList.remove('is-palette-drag-source');
    canvas.classList.remove('is-palette-dragging','is-root-drop');
    canvasDrag=null;
  }
  function bindPaletteDrag(node,create){
    if(!canvas.closest('.page-builder-refresh')||!document.getElementById('builder-section-map'))return;
    node.draggable=true;
    node.title=(node.title?node.title+' — ':'')+'Click to add or drag to canvas';
    node.addEventListener('dragstart',event=>{
      if(busy||!canvas.classList.contains('is-visual-canvas')){event.preventDefault();return;}
      finishCanvasDrag();
      const block=create();
      if(blockCount(blocks())+blockCount([block])>80){
        event.preventDefault();message(t('limit'),true);return;
      }
      canvasDrag={block,palette:node,isNew:true};
      event.dataTransfer.effectAllowed='copy';
      event.dataTransfer.setData('text/plain','FriPeri new block');
      node.classList.add('is-palette-drag-source');
      canvas.classList.add('is-canvas-dragging','is-palette-dragging');
    });
    node.addEventListener('dragend',finishCanvasDrag);
  }
  function destinationAncestors(items){
    if(items===blocks())return [];
    function find(list,parents){
      for(const block of list){
        if(block.type!=='section')continue;
        const next=[...parents,block];
        if(block.children===items)return next;
        const nested=find(block.children,next);
        if(nested)return nested;
      }
      return null;
    }
    return find(blocks(),[]);
  }
  function sectionTreeHeight(block){
    return block.type==='section'?1+Math.max(0,...block.children.map(sectionTreeHeight)):0;
  }
  function commitCanvasDrop(source,dest){
    if(!source||!dest||busy)return;
    if(dest.ancestors.length+sectionTreeHeight(source.block)>3)return;
    if(source.isNew){
      if(blockCount(blocks())+blockCount([source.block])>80)return message(t('limit'),true);
      mutate(()=>{
        dest.items.splice(dest.index,0,source.block);
        dest.ancestors.forEach(b=>collapsedBlocks.delete(b));
        activeStructureBlock=source.block;
        selected=blocks().indexOf(dest.ancestors[0]||source.block);
      });
      return;
    }
    const old=source.items.indexOf(source.block);
    if(old<0)return;
    const index=dest.index-(dest.items===source.items&&old<dest.index?1:0);
    if(dest.items===source.items&&index===old)return;
    mutate(()=>{
      source.items.splice(old,1);
      dest.items.splice(index,0,source.block);
      dest.ancestors.forEach(b=>collapsedBlocks.delete(b));
      activeStructureBlock=source.block;
      selected=blocks().indexOf(dest.ancestors[0]||source.block);
    });
  }
  function canvasDropDestination(event,block,card,items){
    if(!canvasDrag||canvasDrag.block===block||canvasDrag.card?.contains(card))return null;
    const source=canvasDrag;
    const allowed=source.isNew?[]:moveDestinations(source.block,source.items);
    const rect=card.getBoundingClientRect();
    const parent=card.parentElement.closest('.builder-block');
    const parentLayout=parent?.querySelector(':scope > .custom-section')?.dataset.layout;
    const horizontal=['two','three','six','split','reverse_split','actions','custom'].includes(parentLayout)
      && (getComputedStyle(card.parentElement).display==='flex'||getComputedStyle(card.parentElement).gridTemplateColumns.trim().split(/\s+/).length>1);
    const fraction=horizontal?(event.clientX-rect.left)/Math.max(rect.width,1):(event.clientY-rect.top)/Math.max(rect.height,1);
    const inside=block.type==='section'&&fraction>.25&&fraction<.75;
    let destinationItems=inside?block.children:items;
    let index=inside?destinationItems.length:items.indexOf(block)+(fraction>=.5?1:0);
    let ancestors;
    if(source.isNew){
      ancestors=destinationAncestors(destinationItems);
      if(!ancestors||ancestors.length+sectionTreeHeight(source.block)>3)return null;
    }else if(destinationItems===source.items){
      ancestors=source.ancestors;
    }else{
      const dest=allowed.find(entry=>entry.items===destinationItems);
      if(!dest)return null;
      ancestors=dest.ancestors;
    }
    return {items:destinationItems,index,ancestors,mode:inside?'inside':horizontal?(fraction>=.5?'right':'left'):(fraction>=.5?'after':'before')};
  }
  function bindCanvasDrag(block,card,items,header){
    const grip=el('button','builder-canvas-grip','⠿');
    grip.type='button';grip.draggable=true;
    grip.title='Drag block to reorder or move into a section';
    grip.setAttribute('aria-label',grip.title);
    header.prepend(grip);
    grip.addEventListener('dragstart',event=>{
      if(busy)return event.preventDefault();
      event.stopPropagation();
      const ancestors=[];
      let parent=card.parentElement.closest('.builder-block');
      while(parent){const entry=canvasLocations.get(parent);if(entry)ancestors.unshift(entry.block);parent=parent.parentElement.closest('.builder-block');}
      canvasDrag={block,card,items,ancestors};
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('text/plain','FriPeri block');
      card.classList.add('is-canvas-drag-source');
      canvas.classList.add('is-canvas-dragging');
    });
    grip.addEventListener('dragend',finishCanvasDrag);
    card.addEventListener('dragover',event=>{
      if(!canvasDrag||event.target.closest('.builder-block')!==card)return;
      event.stopPropagation();event.preventDefault();
      clearCanvasDrop();canvas.classList.remove('is-root-drop');
      const dest=canvasDropDestination(event,block,card,items);
      event.dataTransfer.dropEffect=dest?(canvasDrag.isNew?'copy':'move'):'none';
      if(dest)card.dataset.canvasDrop=dest.mode;
    });
    card.addEventListener('dragleave',event=>{
      if(!card.contains(event.relatedTarget))delete card.dataset.canvasDrop;
    });
    card.addEventListener('drop',event=>{
      if(!canvasDrag||event.target.closest('.builder-block')!==card)return;
      event.stopPropagation();event.preventDefault();
      const source=canvasDrag;
      const dest=canvasDropDestination(event,block,card,items);
      finishCanvasDrag();
      commitCanvasDrop(source,dest);
    });
  }
  // Blank canvas and gaps outside block cards are valid page-root targets.
  canvas.addEventListener('dragover',event=>{
    if(!canvasDrag||event.target.closest('.builder-block'))return;
    event.preventDefault();clearCanvasDrop();
    canvas.classList.add('is-root-drop');
    event.dataTransfer.dropEffect=canvasDrag.isNew?'copy':'move';
  });
  canvas.addEventListener('dragleave',event=>{
    if(!canvas.contains(event.relatedTarget))canvas.classList.remove('is-root-drop');
  });
  canvas.addEventListener('drop',event=>{
    if(!canvasDrag||event.target.closest('.builder-block'))return;
    event.preventDefault();
    const source=canvasDrag;
    const index=Array.from(canvas.children).filter(n=>n.classList.contains('builder-block')).findIndex(n=>event.clientY<n.getBoundingClientRect().top+n.getBoundingClientRect().height/2);
    const dest={items:blocks(),index:index<0?blocks().length:index,ancestors:[]};
    finishCanvasDrag();commitCanvasDrop(source,dest);
  });
  // Resize only properties already supported by the persisted block schema.
  function bindCanvasResize(block,card,body){
    const specs={
      image:{selector:'.friperi-image-figure',x:'width_px',y:'height_px',mode:'width_mode'},
      button:{selector:':scope > .custom-button',x:'width_px',y:'height',mode:'width_mode'},
      icon_button:{selector:':scope > .custom-icon-button',x:'width_px',y:'height',mode:'width_mode'},
      section:{selector:null,y:'min_height',heightMode:true}
    };
    const spec=specs[block.type];
    if(!spec)return;
    const target=spec.selector?body.querySelector(spec.selector):body;
    if(!target)return;
    const layer=el('div','builder-resize-layer');
    layer.setAttribute('aria-label','Resize block');
    body.append(layer);
    const handles=spec.x?['e','s','se']:['s'];
    const limit=(key,value)=>{
      const definition=appearanceFields[block.type].find(f=>f[0]===key);
      return Math.round(Math.max(definition[1],Math.min(definition[2],value)));
    };
    const position=()=>{
      if(!target.isConnected)return;
      const a=target.getBoundingClientRect(),b=body.getBoundingClientRect();
      layer.style.left=(a.left-b.left+body.scrollLeft-body.clientLeft)+'px';
      layer.style.top=(a.top-b.top+body.scrollTop-body.clientTop)+'px';
      layer.style.width=a.width+'px';layer.style.height=a.height+'px';
    };
    const apply=(direction,w,h)=>{
      block.appearance||={};
      if(direction.includes('e')&&spec.x){
        block.appearance[spec.mode]='custom';
        block.appearance[spec.x]=limit(spec.x,w);
      }
      if(direction.includes('s')&&spec.y){
        if(spec.heightMode)block.appearance.height_mode='custom';
        block.appearance[spec.y]=limit(spec.y,h);
      }
      applyAppearance(block,body);position();
    };
    const commit=()=>{
      checkpoint();
      inspectedBlock=null;inspectedCard=null;
      // Rebuild inspector fields from saved values, not a parallel resize model.
      render();
    };
    for(const direction of handles){
      const handle=el('button','builder-resize-handle');
      handle.type='button';handle.dataset.direction=direction;
      handle.setAttribute('aria-label',direction==='e'?'Resize width':direction==='s'?'Resize height':'Resize width and height');
      handle.title=handle.getAttribute('aria-label')+' (arrow keys supported)';
      layer.append(handle);
      handle.addEventListener('pointerdown',event=>{
        if(event.button!==0||busy)return;
        event.preventDefault();event.stopPropagation();
        const original=block.appearance?{...block.appearance}:undefined;
        const start=target.getBoundingClientRect(),x=event.clientX,y=event.clientY;
        checkpoint();handle.setPointerCapture(event.pointerId);
        card.classList.add('is-resizing');
        let moved=false;
        const move=e=>{
          const dx=e.clientX-x,dy=e.clientY-y;
          if(!moved&&Math.abs(dx)+Math.abs(dy)<3)return;
          moved=true;
          apply(direction,start.width+dx,start.height+dy);
        };
        const finish=e=>{
          handle.removeEventListener('pointermove',move);
          handle.removeEventListener('pointerup',finish);
          handle.removeEventListener('pointercancel',finish);
          card.classList.remove('is-resizing');
          if(e.type==='pointercancel'){
            if(original)block.appearance=original;else delete block.appearance;
            applyAppearance(block,body);position();updateStatus();
          }else if(moved)commit();
        };
        handle.addEventListener('pointermove',move);
        handle.addEventListener('pointerup',finish);
        handle.addEventListener('pointercancel',finish);
      });
      handle.addEventListener('keydown',event=>{
        if(busy||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
        const dx=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
        const dy=event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0;
        if((dx&&!direction.includes('e'))||(dy&&!direction.includes('s')))return;
        event.preventDefault();event.stopPropagation();
        const rect=target.getBoundingClientRect(),step=event.shiftKey?10:1;
        checkpoint();apply(direction,rect.width+dx*step,rect.height+dy*step);commit();
        structureCards.get(block)?.querySelector('.builder-resize-handle[data-direction="'+direction+'"]')?.focus();
      });
    }
    // Selection, viewport changes and panel toggles may all change geometry.
    card.addEventListener('focusin',position);
    card.addEventListener('pointerenter',position);
    if(typeof ResizeObserver!=='undefined'){
      const observer=new ResizeObserver(position);
      observer.observe(target);
      if(target!==body)observer.observe(body);
      card._resizeObserver=observer;
    }
    requestAnimationFrame(position);
  }
  function renderBlocks(items, container, depth) {
    items.forEach((block,index) => {
      const card = el('section','builder-block'+(!depth && selected===index?' is-selected':''));
      structureCards.set(block,card);
      canvasLocations.set(card,{block,items});
      if(canvas.classList.contains('is-visual-canvas')){
        card.dataset.visualBlock=block.type;
        card.tabIndex=0;
        card.setAttribute('aria-label',t(block.type)+' block');
        card.addEventListener('keydown',event=>{
          if(event.target===card && (event.key==='Enter'||event.key===' ')){
            event.preventDefault();highlightStructure(block);
          }
        });
      }
      const selectCard=event=>{
        if(event.target.closest('.builder-block')!==card)return;
        if(canvas.classList.contains('is-visual-canvas')){
          let root=card;while(root.parentElement && root.parentElement!==canvas){const parent=root.parentElement.closest('.builder-block');if(!parent)break;root=parent;}
          selected=Array.from(canvas.children).indexOf(root);
        }
        highlightStructure(block);
      };
      card.addEventListener('click',selectCard);
      card.addEventListener('focusin',selectCard);
      if(depth>0 && block.type!=='section') {
        // Fixed Sunlit Horizon sequence for editor-only child block headers.
        const colors=['#0d3b66','#f4d35e','#ee964b','#f95738','#faf0ca'];
        card.dataset.sunlitChild='true';
        card.style.setProperty('--sunlit-child-color',colors[index%colors.length]);
      }
      if (block.type === 'section') {
        const color=sectionColor(index,depth);
        card.dataset.editorSection='true';
        card.style.setProperty('--editor-section-accent',color);
      }
      if (!depth) card.addEventListener('focusin',() => {
        selected=index;
        Array.from(canvas.children).forEach((node,i)=>node.classList.toggle('is-selected',i===index));
      });
      const hero=heroContent(block);
      const blockType=block.type==='icon'?'Icon':block.type==='icon_button'?'Icon Button':block.type==='brand_logo'?'FriPeri Logo':t(hero?'hero_section':block.type);
      const blockNumber=String(index+1).padStart(2,'0');
      const defaultLabel=blockNumber+' / '+blockType;
      const label=defaultLabel+(block.editor_name?' — '+block.editor_name:'');
      const header=el('header','builder-block-header');
      const toggle=button('',event=>{
        // Clicking the name selects it, while double-clicking begins renaming.
        if(event?.target?.closest('.builder-block-name'))return;
        if (collapsedBlocks.has(block)) collapsedBlocks.delete(block);
        else collapsedBlocks.add(block);
        showBlockState();
        updateCollapseAll();
      },'builder-block-toggle');
      const chevron=el('span','builder-block-chevron');
      chevron.setAttribute('aria-hidden','true');
      const name=el('strong','builder-block-name',label);
      name.title='Double-click to rename this block';
      name.addEventListener('click',event=>{event.stopPropagation();highlightStructure(block);});
      name.addEventListener('dblclick',event=>{
        event.preventDefault();event.stopPropagation();
        if(name.querySelector('input'))return;
        const input=el('input','builder-block-rename-input');
        input.type='text';input.maxLength=100;
        input.value=block.editor_name||'';
        input.placeholder=blockType;
        input.setAttribute('aria-label','Block name');
        const previous=block.editor_name||'';
        const finish=commit=>{
          if(!name.contains(input))return;
          if(commit){
            const value=input.value.trim().replace(/\s+/g,' ').slice(0,100);
            if(value!==previous){checkpoint();block.editor_name=value;checkpoint();renderStructureMap();}
          }
          name.textContent=defaultLabel+(block.editor_name?' — '+block.editor_name:'');
          name.title='Double-click to rename this block';
        };
        input.addEventListener('click',e=>e.stopPropagation());
        input.addEventListener('dblclick',e=>e.stopPropagation());
        input.addEventListener('keydown',e=>{
          e.stopPropagation();
          if(e.key==='Enter'){e.preventDefault();finish(true);}
          else if(e.key==='Escape'){e.preventDefault();finish(false);}
        });
        input.addEventListener('blur',()=>finish(true));
        name.replaceChildren(el('span','builder-block-rename-prefix',defaultLabel+' — '),input);
        input.focus();input.select();
      });
      toggle.append(chevron,name);
      const showBlockState=()=>{
        const expanded=!collapsedBlocks.has(block);
        toggle.setAttribute('aria-expanded',String(expanded));
        card.classList.toggle('is-collapsed',!expanded);
      };
      showBlockState();
      header.append(toggle);
      const actions=el('div','builder-block-actions');
      const move = direction => mutate(()=>{
        [items[index+direction],items[index]]=[items[index],items[index+direction]];
        if (!depth) selected=index+direction;
      });
      const up=button('↑',()=>move(-1));up.title=t('up');up.setAttribute('aria-label',t('up'));up.disabled=index===0;
      const down=button('↓',()=>move(1));down.title=t('down');down.setAttribute('aria-label',t('down'));down.disabled=index===items.length-1;
      const copy=button(t('duplicate'),()=>{
        if(blockCount(blocks())+blockCount([block])>80) return message(t('limit'),true);
        mutate(()=>{
          const duplicate=structuredClone(block);
          const clearAnchors = item => { if (item.type === 'section') { item.anchor=''; item.children.forEach(clearAnchors); } };
          clearAnchors(duplicate);
          items.splice(index+1,0,duplicate);
          if (!depth) selected=index+1;
        });
      });
      if (hero) actions.append(button(t('preview'),()=>previewButton.click()));
      const remove=button(t('remove'),()=>{
        pendingRemoval=()=>{
          mutate(()=>{
            items.splice(index,1);
            if (!depth) selected=Math.min(index,items.length-1);
          });
          const card = canvas.children[Math.max(selected,0)];
          (card?.querySelector('.builder-block-toggle') || document.querySelector('#builder-add-blocks button'))?.focus();
        };
        removeDialog.returnValue='cancel';
        document.getElementById('builder-remove-name').textContent=label;
        removeDialog.showModal();
      });
      const transfer=button('Move to…',()=>moveToSection(block,items));
      transfer.title='Move block to another section';
      transfer.disabled=moveDestinations(block,items).length===0;
      actions.append(up,down,transfer,copy,remove);
      header.append(actions); card.append(header);
      if(canvas.classList.contains('is-visual-canvas'))bindCanvasDrag(block,card,items,header);
      const styles=el('div','builder-style-controls');
      for (const [key,values] of [['tone',['plain','soft','accent','dark','white','page','navigation','secondary','custom']],['width',['normal','wide']],['align',['left','center','right']]]) {
          const label=value=>{
            if(key!=='tone')return t(value);
            return ({
              plain:'Transparent',soft:'Theme accent (soft)',accent:'Theme feature color',
              dark:'Theme navigation (dark)',white:'White',page:'Theme page background',
              navigation:'Theme navigation color',secondary:'Theme secondary accent',custom:'Custom color'
            })[value]||t(value);
          };
          const control=select(t(key),block[key],values.map(v=>[v,label(v)]),v=>{block[key]=v;});
          control.dataset.generalSetting=key;
          if(key==='tone')control.querySelector('span').textContent='Background';
          styles.append(control);
        }
      // Text/color picker — always available for any block type
      if(block.type!=='divider'){
        const textColorPicker = field('Text color',block.foreground||'#17243b',v=>{block.foreground=v;card.querySelector('.custom-block').style.setProperty('--text-color',v);},'color');
        textColorPicker.dataset.generalSetting='foreground';styles.append(textColorPicker);
      }
      if(block.tone==='custom'||block.type==='section') {
        const bgColor = field(block.type==='section'?'Background color':'Block background color',block.background || '#ffffff',v=>{
          block.background=v;const target=card.querySelector(':scope > .custom-block');
          if(block.type==='section'){
            block.tone='custom';
            if(target){for(const tone of ['plain','soft','accent','dark','white','page','navigation','secondary','custom'])target.classList.remove('tone-'+tone);target.classList.add('tone-custom');target.style.setProperty('--section-custom-color',v);}
            const toneSelect=styles.querySelector('[data-general-setting="tone"] select')||card.querySelector('[data-general-setting="tone"] select')||document.querySelector('.builder-block-inspector [data-general-setting="tone"] select');
            if(toneSelect)toneSelect.value='custom';
          }else if(target)target.style.backgroundColor=v;
        },'color');
        bgColor.dataset.generalSetting='background';
        if(block.type==='section')bgColor.append(el('small','builder-help','Choosing a color switches Background to Custom color.'));
        styles.append(bgColor);
      }
      if(block.type==='heading')styles.append(select(t('heading'),block.level,[['h1','H1'],['h2','H2'],['h3','H3']],v=>{block.level=v;}));
      card.append(styles);
      const body=el('div',`custom-block custom-${block.type} tone-${block.tone} align-${block.align} width-${block.width}`);
      if(block.tone==='custom') {
        if(block.type==='section')body.style.setProperty('--section-custom-color',block.background||'#ffffff');
        else body.style.backgroundColor=block.background || '#ffffff';
      }
      if(block.foreground) body.style.setProperty('--text-color',block.foreground);
      if (block.type === 'section') sectionEditor(block,body,card,depth,hero);
      else {
        const appearance=block.type==='image'?imageAppearanceControls(block,body):block.type==='callout'?calloutAppearanceControls(block,body):appearanceControls(block,body);if(appearance)card.append(appearance);
      }
      if(block.type==='category') {
        const options = config.categories.map(cat=>[cat.slug,cat.name]);
        if(!options.some(([slug])=>slug===block.category))options.unshift([block.category,block.category || '—']);
        body.append(select(t('category_source'),block.category,options,v=>{block.category=v;}));
        body.append(select(t('count'),String(block.count),Array.from({length:16},(_,i)=>[String(i+1),String(i+1)]),v=>{block.count=Number(v);}));
        body.append(el('p','builder-help',t('category_help')));
      }
      if (block.type==='heading') {
        const heading=el(block.level);
        const accent=el('span','section-heading-accent',block.accent || '');
        const highlightedText=editable('span',block.text,t('heading_hint'),v=>{block.text=v;});
        const space=el('span','section-heading-accent-gap',' ');
        heading.append(highlightedText,space,accent);
        body.append(heading,field('Text (optional)',block.accent,value=>{block.accent=value;accent.textContent=value;}));
      }
      if(block.type==='legacy_html') {
        body.append(el('p','builder-help',t('legacy_help')));
        const source = el('textarea','builder-legacy-source');
        source.value = block.html; source.rows = 12; source.setAttribute('aria-label',t('legacy_html'));
        source.addEventListener('input',()=>{block.html=source.value;change();});
        body.append(source);
      }
      let imageControls = null;
      if(block.type==='text') {
        const editor=editable('div',block.html,t('text_hint'),v=>{block.html=v;},true);editor.classList.add('custom-rich-text');
        const toolbar=richToolbar(editor,block);
        card.append(toolbar); body.append(editor); imageControls=inlineImages(editor,block);
      }
      if(block.type==='list') {
        const toggle=el('label','builder-ordered');const check=el('input');check.type='checkbox';check.checked=block.ordered;check.addEventListener('change',()=>mutate(()=>{block.ordered=check.checked;}));toggle.append(check,el('span','',t('ordered')));body.append(toggle);
        const list=el(block.ordered?'ol':'ul');
        block.items.forEach((item,i)=>{const li=el('li');li.append(editable('span',item,t('item'),v=>{block.items[i]=v;}),button('×',()=>mutate(()=>block.items.splice(i,1))));li.lastChild.setAttribute('aria-label',t('remove'));list.append(li);});body.append(list,button(t('add_item'),()=>{if(block.items.length<100)mutate(()=>block.items.push(t('item')));}));
      }
      if(block.type==='chart'){
        const chart=el('div','friperi-chart');body.append(chart);
        window.FriPeriChart?.render(chart,block);
        const controls=el('div','builder-chart-controls');
        controls.append(select('Chart type',block.chart_type,[['bar','Bar'],['column','Column'],['pie','Pie']],v=>{
          if(v==='pie'&&block.chart_data.some(r=>r.value<0)){message('Pie charts require non-negative values.',true);return;}
          block.chart_type=v;
        }),field('Chart title',block.title,v=>{block.title=v;window.FriPeriChart?.render(chart,block);}));
        if(block.chart_type!=='pie')controls.append(field('Horizontal axis title',block.x_label,v=>{block.x_label=v;window.FriPeriChart?.render(chart,block);}),field('Vertical axis title',block.y_label,v=>{block.y_label=v;window.FriPeriChart?.render(chart,block);}));
        for(const [key,label] of [['legend','Show legend'],['show_values','Show values']]){
          const toggle=el('label','builder-chart-check'),check=el('input');check.type='checkbox';check.checked=block[key]!==false;
          check.addEventListener('change',()=>mutate(()=>{block[key]=check.checked;}));toggle.append(check,el('span','',label));controls.append(toggle);
        }
        controls.append(button('Edit chart data',()=>editChartData(block),'builder-tool builder-media-library-button'));
        body.append(controls);
      }
      if(block.type==='table') {
        const wrap=el('div','custom-table-scroll'),table=el('table');
        block.rows.forEach((row,r)=>{const tr=el('tr');row.forEach((cell,c)=>{const node=editable(r===0&&block.header!==false?'th':'td',cell,t('item'),v=>{block.rows[r][c]=v;});const style=block.cell_styles?.[r]?.[c];if(style?.background)node.style.backgroundColor=style.background;if(style?.color)node.style.color=style.color;tr.append(node);});table.append(tr);});wrap.append(table);body.append(tableCellControls(block,table),wrap);
        const tools=el('div','builder-table-tools builder-table-dimensions');
        const dimension=(label,count,min,max,addAction,removeAction)=>{
          const row=el('div','builder-table-dimension');
          const less=button('−',removeAction),more=button('+',addAction);
          less.disabled=count<=min;more.disabled=count>=max;
          less.title='Remove last '+label.toLowerCase().replace(/s$/,'');
          more.title='Add '+label.toLowerCase().replace(/s$/,'');
          less.setAttribute('aria-label',less.title);more.setAttribute('aria-label',more.title);
          row.append(el('span','builder-table-dimension-label',label),less,el('output','',String(count)),more);
          return row;
        };
        tools.append(
          dimension('Rows',block.rows.length,1,30,
            ()=>mutate(()=>{block.rows.push(Array(block.rows[0]?.length||2).fill(''));syncCellStyles(block);}),
            ()=>mutate(()=>{block.rows.pop();syncCellStyles(block);})),
          dimension('Columns',block.rows[0]?.length||0,1,8,
            ()=>mutate(()=>{block.rows.forEach(row=>row.push(''));syncCellStyles(block);}),
            ()=>mutate(()=>{block.rows.forEach(row=>row.pop());syncCellStyles(block);}))
        );
        const header=el('label','builder-ordered builder-table-header');
        const check=el('input');check.type='checkbox';check.checked=block.header!==false;
        check.addEventListener('change',()=>mutate(()=>{block.header=check.checked;}));
        header.append(check,el('span','','First row is a header'));
        tools.append(header,el('p','builder-help','+ adds at the end; − removes the last row or column. Undo restores removed cells.'));
        body.append(tools,field(t('caption'),block.caption,v=>{block.caption=v;}));
      }
      if(['image','video'].includes(block.type))media(block,body);
      if (block.type==='button') {
        const preview=el('span','custom-button');
        const icon=el('span','builder-button-icon'); icon.setAttribute('aria-hidden','true');
        preview.append(editable('span',block.text,t('button'),v=>{block.text=v;}),icon);
        body.append(preview,field(t('url'),block.url,v=>{block.url=v;}));
      }
      if(block.type==='brand_logo') {
        const feature=el('div','friperi-logo-feature');
        const brand=el('div','friperi-logo-mark');
        const image=el('img');image.src='/static/images/FriPeri_Logo.png';image.alt='FriPeri logo';
        brand.append(image);
        const words=el('div','friperi-logo-feature-copy');words.append(el('strong','','FriPeri'),el('span','','Ideas deserve a home.'));
        const mock=el('div','friperi-product-mock');
        mock.setAttribute('aria-hidden','true');
        const sidebar=el('span','mock-sidebar');for(let i=0;i<4;i++)sidebar.append(el('i'));
        const content=el('span','mock-content');content.append(el('b'),el('i'),el('i'),el('em'));
        mock.append(sidebar,content);
        feature.append(brand,words,mock);body.append(feature);
      }
      if(block.type==='icon_button' || block.type==='icon') {
        const names=["house","arrow-right","arrow-left","arrow-up-right","envelope","telephone","search","download","share","link-45deg","github","linkedin","instagram","youtube","heart","star","plus-lg","chevron-right","geo-alt","calendar","file-earmark-text","book","chat-dots","globe","people","graph-up","gear","play-fill","camera","image","info-circle","question-circle","arrow-down","arrow-down-circle-fill","arrow-up","arrow-up-circle-fill","arrow-left-circle-fill","arrow-right-circle-fill","arrow-left-short","arrow-right-short","arrow-up-short","arrow-down-short","chevron-up","chevron-down","chevron-left","chevron-double-left","chevron-double-right","chevron-double-up","chevron-double-down","arrow-up-left","arrow-down-left","arrow-down-right","box-arrow-up-right","check-lg","check-circle","x-lg","plus-circle","minus-circle","lightning-charge","bar-chart","bar-chart-line","pie-chart","diagram-3","share-fill","cloud-download","person","person-circle","shield-check","mortarboard","journal-text","chat-square-text","database","code-slash","layers","palette","brush","flower1","sun","moon","compass","pin-map","paperclip","clock","bell","flag","eye","lock","unlock"];
        const standalone=block.type==='icon';
        const preview=el('span',standalone?'friperi-standalone-icon':'custom-button custom-icon-button');
        const glyph=el('i','bi bi-'+(block.icon_name || (standalone?'star':'house')));
        glyph.setAttribute('aria-hidden','true');preview.append(glyph);body.append(preview);
        body.append(select('Icon',block.icon_name || (standalone?'star':'house'),
          names.map(name=>[name,({
            'arrow-down':'Down Arrow — Light','arrow-down-circle-fill':'Down Arrow — Heavy',
            'arrow-up':'Up Arrow — Light','arrow-up-circle-fill':'Up Arrow — Heavy',
            'arrow-left':'Left Arrow — Light','arrow-left-circle-fill':'Left Arrow — Heavy',
            'arrow-right':'Right Arrow — Light','arrow-right-circle-fill':'Right Arrow — Heavy'
          })[name]||name.replaceAll('-',' ').replace(/^./,c=>c.toUpperCase())]),
          value=>{block.icon_name=value;glyph.className='bi bi-'+value;}));
        if(standalone){
          body.append(field('Accessible description (optional)',block.icon_label||'',value=>{
            block.icon_label=value.slice(0,160);
            if(block.icon_label){preview.setAttribute('role','img');preview.setAttribute('aria-label',block.icon_label);}
            else{preview.removeAttribute('role');preview.removeAttribute('aria-label');}
          }));
          if(block.icon_label){preview.setAttribute('role','img');preview.setAttribute('aria-label',block.icon_label);}
        }else{
          body.append(field('Accessible label',block.text||'Home',value=>{block.text=value;}));
          body.append(field(t('url'),block.url,value=>{block.url=value;}));
        }
      }
      if(block.type==='quote') {
        const quote=el('blockquote');
        quote.append(editable('p',block.text,t('quote_hint'),v=>{block.text=v;}));
        const figure=el('figure');figure.append(quote,editable('figcaption',block.attribution,t('attribution'),v=>{block.attribution=v;}));body.append(figure);
      }
      if(block.type==='callout') {
        const content=el('div','friperi-callout-inner');
        content.dataset.imagePosition=block.appearance?.image_position||'none';
        const copy=el('div','friperi-callout-copy');
        const glyph=el('span','friperi-feature-icon');const glyphIcon=el('i');glyph.append(glyphIcon);glyph.setAttribute('aria-hidden','true');
        const refreshIcon=()=>{glyph.hidden=!block.card_icon;glyphIcon.className=block.card_icon?'bi bi-'+block.card_icon:'';};refreshIcon();
        const linkPreview=el('span','friperi-feature-link');const linkText=el('span','',block.card_link_label||'');linkPreview.append(linkText,el('i','bi bi-arrow-right'));linkPreview.hidden=!(block.card_link_label&&block.card_link_url);
        copy.append(glyph,editable('h3',block.title,t('heading_hint'),v=>{block.title=v;}),
                    editable('p',block.text,t('text_hint'),v=>{block.text=v;}),linkPreview);
        const featureFields=el('div','builder-callout-feature-fields');
        const icons=['','layers','people','globe','graph-up','bar-chart','star','heart','check-circle','clock','download','book','database','lightning-charge','shield-check','mortarboard','gear','image','palette','code-slash','chat-dots','envelope','compass'];
        featureFields.append(select('Feature icon',block.card_icon||'',icons.map(v=>[v,v||'None']),v=>{block.card_icon=v;refreshIcon();}),field('Link label',block.card_link_label||'',v=>{block.card_link_label=v;linkText.textContent=v;linkPreview.hidden=!(v&&block.card_link_url);}),field('Link URL',block.card_link_url||'',v=>{block.card_link_url=v.trim();linkPreview.hidden=!(block.card_link_label&&block.card_link_url);}));card.append(featureFields);
        const renderCalloutImage=()=>{
          content.querySelector('.friperi-callout-media')?.remove();
          if(block.image_url && (block.appearance?.image_position||'none')!=='none'){
            const frame=el('figure','friperi-callout-media');
            const img=el('img');img.src=block.image_url;img.alt=block.image_alt||'';
            img.loading='lazy';frame.append(img);content.prepend(frame);
          }
          content.dataset.imagePosition=block.appearance?.image_position||'none';
        };
        content.append(copy);body.append(content);renderCalloutImage();
        const fields=el('div','builder-callout-media-fields');
        const url=field('Image URL (optional)',block.image_url||'',v=>{block.image_url=v.trim();if(block.image_url && (block.appearance?.image_position||'none')==='none')block.appearance={...block.appearance,image_position:'right'};renderCalloutImage();});
        fields.append(el('h4','','Optional image'));
        fields.append(url);
        const uploadLabel=el('label','builder-field');
        uploadLabel.append(el('span','','Upload image (PNG, JPEG or WebP)'));
        const file=el('input');file.type='file';file.accept='image/png,image/jpeg,image/webp';
        file.addEventListener('change',()=>upload(file.files[0],{type:'image'},value=>{
          block.image_url=value;url.querySelector('input').value=value;
          if((block.appearance?.image_position||'none')==='none')block.appearance={...block.appearance,image_position:'right'};
          renderCalloutImage();change();
        }));
        uploadLabel.append(file);fields.append(uploadLabel,libraryButton(value=>mutate(()=>{
          block.image_url=value;
          if((block.appearance?.image_position||'none')==='none')block.appearance={...block.appearance,image_position:'right'};
        })));
        fields.append(field('Image alternative text',block.image_alt||'',v=>{
          block.image_alt=v;content.querySelector('.friperi-callout-media img')?.setAttribute('alt',v);
        }));
        fields.append(button('Remove image',()=>{
          block.image_url='';url.querySelector('input').value='';renderCalloutImage();change();
        }));
        card.append(fields);
      }
      if(block.type==='team') {
        const group=el('div','custom-team-grid builder-team-grid');
        const preview=el('div','custom-team-grid builder-team-preview');
        const updateTeamPreview=()=>{
          preview.replaceChildren();
          const settings=block.appearance||{};
          Object.assign(preview.dataset,{
            teamDirection:settings.direction||'vertical',
            teamStyle:settings.style||'classic',
            teamColumns:settings.columns||3
          });
          preview.style.setProperty('--block-photo-width',(settings.photo_width||180)+'px');
          preview.style.setProperty('--block-gap',(settings.gap||24)+'px');
          preview.style.setProperty('--block-card-padding',(settings.card_padding??20)+'px');
          preview.style.setProperty('--block-radius',(settings.radius??16)+'px');
          preview.style.setProperty('--block-card-background',settings.card_background||'#ffffff');
          preview.style.setProperty('--block-accent-color',settings.accent_color||'#286e7a');
          preview.style.setProperty('--block-title-size',(settings.title_size||14)+'px');
          preview.style.setProperty('--block-title-color',settings.title_color||'#65738a');
          preview.dataset.titleWeight=settings.title_weight||'normal';
          preview.dataset.titleStyle=settings.title_style||'normal';
          preview.dataset.titleFont=settings.title_font||'inherit';
          block.items.forEach(item=>{
            const member=el('div','custom-team-member');
            const frame=el('div','custom-team-photo-frame shape-'+(item.shape||'rectangle')+' orientation-'+(item.orientation||'portrait'));
            if(item.photo && safeURL(item.photo,true)){
              const photo=el('img','custom-team-photo');photo.src=item.photo;photo.alt=item.name||'';
              photo.style.objectFit=item.fit||'cover';
              photo.style.objectPosition=(item.focal_x??50)+'% '+(item.focal_y??50)+'%';
              frame.append(photo);
            }else frame.append(el('div','custom-team-photo-empty'));
            const info=el('div','custom-team-info');
            info.append(el('h3','custom-team-name',item.name||'Team member'),
              el('p','custom-team-title',item.title||'Role or specialization'));
            if(item.bio)info.append(el('p','custom-team-bio',item.bio));
            const links=el('div','custom-team-links');
            const accounts=[
              ['twitter','twitter-x','Twitter / X'],
              ['linkedin','linkedin','LinkedIn'],
              ['website','globe','Personal website'],
              ['email','envelope','Email']
            ];
            for(const [key,iconName,label] of accounts){
              const value=(item[key]||'').trim();
              if(!value)continue;
              if(key==='email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))continue;
              if(key!=='email' && !safeURL(value))continue;
              const href=key==='email'?'mailto:'+value:value;
              const link=el('a','custom-team-social-link');
              link.href=href;link.title=label;link.setAttribute('aria-label',label);
              link.target=key==='email'?'_self':'_blank';
              if(key!=='email')link.rel='noopener noreferrer';
              const symbol=el('i','bi bi-'+iconName);
              symbol.setAttribute('aria-hidden','true');link.append(symbol);links.append(link);
            }
            if(links.childElementCount)info.append(links);
            member.append(frame,info);preview.append(member);
          });
        };
        updateTeamPreview();
        body.append(el('p','builder-help','Published layout preview — change Team design above to update the arrangement.'),preview);

        block.items.forEach((item,i)=>{
          const row=el('div','builder-repeat-item builder-team-member');
          const portrait=el('div','builder-team-portrait');
          portrait.dataset.shape=item.shape || 'rectangle';
          portrait.dataset.orientation=item.orientation || 'landscape';
          portrait.setAttribute('aria-label',t('team_drag_help'));
          const image=el('img');
          const cropX=()=>Number.isFinite(item.focal_x)?item.focal_x:50;
          const cropY=()=>Number.isFinite(item.focal_y)?item.focal_y:50;
          const cropZoom=()=>Number.isFinite(item.zoom)?item.zoom:1;
          const updateCrop=()=>{
            if(!image.parentElement)return;
            image.style.objectFit=item.fit||'cover';
            // Keep the frame fixed while the photo moves inside it.
            // The object-position moves the fitted source image; the transform
            // adds predictable, bounded panning when zoomed in.
            const zoom=cropZoom();
            const offsetX=(50-cropX())*(zoom-1)/zoom;
            const offsetY=(50-cropY())*(zoom-1)/zoom;
            image.style.objectPosition=`${cropX()}% ${cropY()}%`;
            image.style.transformOrigin='center center';
            image.style.transform=`translate(${offsetX}%, ${offsetY}%) scale(${zoom})`;
          };
          if(safeURL(item.photo||'',true)){
            image.src=item.photo;image.alt='';
            portrait.append(image);
            updateCrop();
          } else portrait.append(el('span','builder-team-photo-placeholder','＋'));
          const controls=el('div','builder-team-controls');
          controls.append(
            field(t('team_name'),item.name||'',value=>{item.name=value;updateTeamPreview();}),
            field(t('team_title'),item.title||'',value=>{item.title=value;updateTeamPreview();}),
            field('Short biography',item.bio||'',value=>{item.bio=value.slice(0,1500);updateTeamPreview();}),
            field('Twitter / X URL',item.twitter||'',value=>{item.twitter=value.trim();updateTeamPreview();}),
            field('LinkedIn URL',item.linkedin||'',value=>{item.linkedin=value.trim();updateTeamPreview();}),
            field('Personal website URL',item.website||'',value=>{item.website=value.trim();updateTeamPreview();}),
            field('Email address',item.email||'',value=>{item.email=value.trim();updateTeamPreview();}),
            field(t('team_photo'),item.photo||'',value=>{item.photo=value.trim();updateTeamPreview();})
          );
          const uploader=el('label','builder-field');
          uploader.append(el('span','',t('upload')));
          const file=el('input');file.type='file';file.accept='image/png,image/jpeg,image/webp';
          file.addEventListener('change',()=>upload(file.files[0],{type:'image'},url=>{
            mutate(()=>{item.photo=url;item.zoom=1;item.focal_x=50;item.focal_y=50;});
          }));
          uploader.append(file);controls.append(uploader,libraryButton(url=>mutate(()=>{item.photo=url;item.zoom=1;item.focal_x=50;item.focal_y=50;})));
          controls.append(select(t('team_shape'),item.shape||'rectangle',[
            ['rectangle',t('team_rectangle')],['circle',t('team_circle')]
          ],value=>{item.shape=value;}));
          controls.append(select(t('team_orientation'),item.orientation||'landscape',[
            ['landscape',t('team_landscape')],['portrait',t('team_portrait')]
          ],value=>{item.orientation=value;}));

          const cropControls=el('div','builder-team-crop-controls');
          cropControls.append(select(t('team_fit'),item.fit||'cover',[
            ['cover',t('team_fit_cover')],['contain',t('team_fit_contain')]
          ],value=>{item.fit=value;}));
          const zoomLabel=el('label','builder-team-zoom');
          zoomLabel.append(el('span','',t('team_zoom')));
          const zoomSlider=el('input');
          zoomSlider.type='range';zoomSlider.min='1';zoomSlider.max='3';zoomSlider.step='0.05';zoomSlider.value=String(cropZoom());
          const zoomValue=el('output','',Math.round(cropZoom()*100)+'%');
          zoomSlider.addEventListener('input',()=>{
            item.zoom=Number(zoomSlider.value);
            zoomValue.textContent=Math.round(item.zoom*100)+'%';
            updateCrop();change();
          });
          zoomLabel.append(zoomSlider,zoomValue);
          const resetCrop=button(t('team_reset_crop'),()=>mutate(()=>{
            item.zoom=1;item.focal_x=50;item.focal_y=50;
          }));
          cropControls.append(zoomLabel,resetCrop,el('p','builder-help',t('team_drag_help')));
          controls.append(cropControls);

          if(image.parentElement){
            let pointer=null;
            portrait.addEventListener('pointerdown',event=>{
              if(event.button!==0)return;
              event.preventDefault();
              pointer={id:event.pointerId,x:event.clientX,y:event.clientY,
                       originX:cropX(),originY:cropY()};
              portrait.setPointerCapture(event.pointerId);
            });
            portrait.addEventListener('pointermove',event=>{
              if(!pointer||event.pointerId!==pointer.id)return;
              const width=portrait.clientWidth||1,height=portrait.clientHeight||1;
              const zoom=cropZoom();
              // Dragging right/down should move the image right/down.
              // A zoomed image needs a larger focal change per pixel.
              const factor=Math.max(1,zoom/(Math.max(zoom-1,0.15)));
              item.focal_x=Math.max(0,Math.min(100,Math.round((pointer.originX-(event.clientX-pointer.x)/width*100*factor)*100)/100));
              item.focal_y=Math.max(0,Math.min(100,Math.round((pointer.originY-(event.clientY-pointer.y)/height*100*factor)*100)/100));
              updateCrop();change();
            });
            const stop=event=>{if(pointer&&pointer.id===event.pointerId){pointer=null;checkpoint();}};
            portrait.addEventListener('pointerup',stop);
            portrait.addEventListener('pointercancel',stop);
            portrait.addEventListener('lostpointercapture',()=>{pointer=null;});
          }
          const ordering=el('div','builder-team-order');
          const up=button('↑',()=>mutate(()=>{
            [block.items[i-1],block.items[i]]=[block.items[i],block.items[i-1]];
          }));
          up.disabled=i===0;up.title=t('up');up.setAttribute('aria-label',t('up'));
          const down=button('↓',()=>mutate(()=>{
            [block.items[i],block.items[i+1]]=[block.items[i+1],block.items[i]];
          }));
          down.disabled=i===block.items.length-1;down.title=t('down');down.setAttribute('aria-label',t('down'));
          ordering.append(up,down,button(t('remove'),()=>mutate(()=>block.items.splice(i,1))));
          row.append(portrait,controls,ordering);
          group.append(row);
        });
        body.append(group,button(t('add_item'),()=>{
          if(block.items.length<8)mutate(()=>block.items.push({photo:'',name:'',title:'',bio:'',twitter:'',linkedin:'',website:'',email:'',shape:'rectangle',orientation:'portrait',fit:'cover',zoom:1,focal_x:50,focal_y:50}));
        }));
      }
      if(['stats','faq'].includes(block.type)) {
        const group=el('div',block.type==='stats'?'custom-stats-grid':'custom-faq-items');
        const keys=block.type==='stats'?['value','label']:['question','answer'];
        block.items.forEach((item,i)=>{
          const row=el('div','builder-repeat-item');
          if(block.type==='stats'){
            const decoration=el('div','builder-stat-decoration');
            const icon=el('i','bi custom-stat-icon');
            const refresh=()=>{icon.className='bi custom-stat-icon'+(item.icon?' bi-'+item.icon:'');icon.hidden=!item.icon;};refresh();icon.setAttribute('aria-hidden','true');
            const options=['','people','globe','graph-up','bar-chart','star','heart','check-circle','clock','download','book','database','lightning-charge','shield-check','mortarboard','gear'];
            const picker=select('Icon',item.icon||'',options.map(v=>[v,v||'None']),v=>{item.icon=v;refresh();change();});
            decoration.append(picker,field('Prefix',item.prefix||'',v=>{item.prefix=v;prefix.textContent=v;change();}),field('Suffix',item.suffix||'',v=>{item.suffix=v;suffix.textContent=v;change();}));
            const prefix=el('span','custom-stat-prefix',item.prefix||'');const suffix=el('span','custom-stat-suffix',item.suffix||'');
            const value=el('div','custom-stat-value');value.append(prefix,editable('span',item.value,t('value'),v=>{item.value=v;}),suffix);
            row.append(icon,value,editable('p',item.label,t('stat_label'),v=>{item.label=v;}));row.lastElementChild.classList.add('custom-stat-label');
            row.append(decoration,button(t('remove'),()=>mutate(()=>block.items.splice(i,1))));group.append(row);return;
          }
          keys.forEach(key=>{const itemNode=editable(key==='value'?'strong':'p',item[key],t(key==='label'?'stat_label':key),v=>{item[key]=v;});if(block.type==='stats')itemNode.classList.add('custom-stat-'+key);row.append(itemNode);});
          row.append(button(t('remove'),()=>mutate(()=>block.items.splice(i,1))));group.append(row);
        });
        if(block.type==='stats'){
          const toggle=el('label','builder-ordered builder-stats-counter');
          const check=el('input');check.type='checkbox';check.checked=block.appearance?.count_up==='yes';
          check.addEventListener('change',()=>mutate(()=>{block.appearance={...block.appearance,count_up:check.checked?'yes':'no'};}));
          toggle.append(check,el('span','','Count-up animation'));body.append(toggle);
        }
        body.append(group,button(t('add_item'),()=>{
          const limit=block.type==='stats'?8:20;
          if(block.items.length<limit)mutate(()=>block.items.push(Object.fromEntries(keys.map(key=>[key,'']))));
        }));
      }
      if(block.type==='divider') {
        const settings=el('div','builder-divider-controls');
        const visual=el('div','builder-divider-line');
        const styleName=()=>block.line_style||'single';
        const paths={
          wave:'M0 24 C150 5 250 5 400 24 S650 43 800 24 S1050 5 1200 24',
          'wave-tight':'M0 24 C65 14 135 14 200 24 S335 34 400 24 S535 14 600 24 S735 34 800 24 S935 14 1000 24 S1135 34 1200 24',
          arc:'M0 32 Q600 -16 1200 32',
          swoosh:'M0 39 C330 38 460 3 690 17 S1020 38 1200 6'
        };
        const draw=()=>{
          visual.replaceChildren();
          visual.style.setProperty('--divider-width',(block.line_width??1)+'px');
          visual.style.setProperty('--divider-color',block.line_color||'#a5b3be');
          visual.className='builder-divider-line style-'+styleName();
          if(['wave','wave-tight','zigzag','arc','swoosh'].includes(styleName())){
            const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
            svg.setAttribute('viewBox','0 0 1200 48');
            svg.setAttribute('preserveAspectRatio','none');
            svg.setAttribute('aria-hidden','true');
            const path=document.createElementNS('http://www.w3.org/2000/svg','path');
            let d=paths[styleName()];
            if(styleName()==='zigzag'){
              const bits=['M0 24'];
              for(let x=0;x<1200;x+=50)bits.push('L'+(x+25)+' 18 L'+(x+50)+' 30');
              d=bits.join(' ');
            }
            path.setAttribute('d',d);
            path.setAttribute('fill','none');
            path.setAttribute('stroke','var(--divider-color)');
            path.setAttribute('stroke-width','var(--divider-width)');
            path.setAttribute('vector-effect','non-scaling-stroke');
            path.setAttribute('stroke-linecap','round');
            path.setAttribute('stroke-linejoin','round');
            svg.append(path);visual.append(svg);
          }else visual.append(el('hr'));
        };
        const makeNumber=(label,value,min,max,update)=>{
          const wrap=el('label','builder-field');
          const input=el('input');input.type='number';
          input.min=String(min);input.max=String(max);input.step='1';input.value=String(value);
          wrap.append(el('span','',label),input);
          input.addEventListener('change',()=>{
            const numeric=Math.max(min,Math.min(max,Math.round(Number(input.value)||0)));
            input.value=String(numeric);update(numeric);change();
          });
          return wrap;
        };
        const widthControl=makeNumber('Line width (px)',block.line_width??1,1,20,value=>{
          block.line_width=value;draw();
        });
        const styleLabel=el('label','builder-select');styleLabel.append(el('span','','Line style'));
        const styleInput=el('select');
        for(const [key,label] of [
          ['single','Fine line'],['double','Double hairline'],['fade','Soft fade'],
          ['dashed','Delicate dashes'],['dotted','Round dots'],
          ['wave','Gentle wave'],['wave-tight','Soft ripple'],['arc','Elegant arc'],
          ['swoosh','Flowing curve'],['zigzag','Subtle zigzag']
        ])styleInput.add(new Option(label,key));
        styleInput.value=styleName();
        styleInput.addEventListener('change',()=>{
          block.line_style=styleInput.value;draw();change();
        });
        styleLabel.append(styleInput);
        const colorLabel=el('label','builder-field');colorLabel.append(el('span','','Line color'));
        const colorInput=el('input');colorInput.type='color';
        colorInput.value=block.line_color||'#a5b3be';
        colorInput.addEventListener('input',()=>{
          block.line_color=colorInput.value;draw();change();
        });colorLabel.append(colorInput);
        settings.append(widthControl,styleLabel,colorLabel);
        body.append(settings,visual);
        draw();
      }
      applyAppearance(block,body);
      card.append(body);
      if(card._sectionAddControls)card.append(card._sectionAddControls);
      if(imageControls) card.append(imageControls);
      collectInspectorSettings(block,card);
      container.append(card);
      if(canvas.classList.contains('is-visual-canvas'))bindCanvasResize(block,card,body);
    });
  }
  const palette=canvas.closest('.builder-layout')?.querySelector('.builder-palette');
  const workspaceTools=canvas.closest('.builder-layout')?.querySelector('.builder-workspace-tools');
  if(palette && workspaceTools && canvas.closest('.page-builder-refresh')){
    const layout=canvas.closest('.builder-layout');
    layout.classList.add('has-top-block-palette');
    const rows=el('div','builder-top-palette');
    for(const [label,id] of [['Blocks','builder-add-blocks'],['Templates','builder-section-presets']]){
      const row=el('div','builder-top-palette-row');
      row.append(el('strong','builder-top-palette-label',label),document.getElementById(id));
      rows.append(row);
    }
    workspaceTools.append(rows);
    palette.hidden=true;
  }

  // Device view is editor-only state: never included in documents or history.
  if(workspaceTools && canvas.closest('.page-builder-refresh') && document.getElementById('builder-section-map')){
    const modes=[
      {id:'desktop',label:'Desktop',icon:'display',width:null},
      {id:'tablet',label:'Tablet',icon:'tablet',width:768},
      {id:'mobile',label:'Mobile',icon:'phone',width:390}
    ];
    const toolbar=el('div','builder-device-toolbar');
    toolbar.setAttribute('role','group');toolbar.setAttribute('aria-label','Canvas viewport');
    const choices=el('div','builder-device-choices');
    const readout=el('output','builder-device-width');
    readout.setAttribute('aria-live','polite');
    const controls=[];
    let current=modes[0];
    const measure=()=>{
      const width=Math.round(canvas.getBoundingClientRect().width);
      readout.textContent=width+' px'+(current.width===null?' · Full workspace':width<current.width?' · Fit to workspace':'');
      readout.title=(current.width===null?'Full workspace':'Target: '+current.width+' px')+'; actual canvas: '+width+' px';
    };
    function activate(mode){
      current=mode;
      canvas.dataset.device=mode.id;
      canvas.style.setProperty('--builder-device-width',mode.width===null?'none':mode.width+'px');
      controls.forEach(([id,node])=>node.setAttribute('aria-pressed',String(id===mode.id)));
      measure();
    }
    for(const mode of modes){
      const node=button('',()=>activate(mode),'builder-device-button');
      const icon=el('i','bi bi-'+mode.icon);icon.setAttribute('aria-hidden','true');
      node.append(icon,el('span','',mode.label));
      node.title=mode.label+' — '+(mode.width===null?'Full workspace':mode.width+' px target');
      controls.push([mode.id,node]);choices.append(node);
    }
    toolbar.append(el('strong','builder-device-label','Canvas view'),choices,readout);
    workspaceTools.append(toolbar);
    activate(current);
    if(typeof ResizeObserver!=='undefined')new ResizeObserver(measure).observe(canvas);
    else window.addEventListener('resize',measure);
  }

  if(palette && typeof ResizeObserver!=='undefined'){
    const measurePalette=()=>palette.style.setProperty('--builder-palette-height',palette.getBoundingClientRect().height+'px');
    new ResizeObserver(measurePalette).observe(palette);
    measurePalette();
  }
  const collapseAllButton=document.getElementById('builder-collapse-all');
  const expandAllButton=document.getElementById('builder-expand-all');
  const focusButton=document.getElementById('builder-focus');
  const allBlocks=items=>items.flatMap(block=>[block,...allBlocks(block.children||[])]);
  const updateCollapseAll=()=>{
    const every=allBlocks(blocks());
    const noneOpen=every.length>0 && every.every(block=>collapsedBlocks.has(block));
    const noneClosed=every.length>0 && every.every(block=>!collapsedBlocks.has(block));
    if(collapseAllButton)collapseAllButton.disabled=busy>0||!every.length||noneOpen;
    if(expandAllButton)expandAllButton.disabled=busy>0||!every.length||noneClosed;
  };
  collapseAllButton?.addEventListener('click',()=>{
    allBlocks(blocks()).forEach(block=>collapsedBlocks.add(block));
    render();
  });
  expandAllButton?.addEventListener('click',()=>{
    allBlocks(blocks()).forEach(block=>collapsedBlocks.delete(block));
    render();
  });
  focusButton?.addEventListener('click',()=>{
    const layout=canvas.closest('.builder-layout');
    const active=layout.classList.toggle('is-focus-mode');
    focusButton.textContent=active?'Show block palette':'Focus canvas';
    // Recalculate the layout immediately after the grid column changes.
    // Avoid persisting focus mode across editor routes.
    layout.style.minWidth='0';
    layout.querySelector('.builder-workspace')?.style.setProperty('min-width','0');
    focusButton.setAttribute('aria-pressed',String(active));
  });
  document.getElementById('builder-language').addEventListener('change',event=>{checkpoint();language=event.target.value;selected=-1;document.querySelectorAll('[data-builder-language-fields]').forEach(node=>{node.hidden=node.dataset.builderLanguageFields!==language;});render();});
  document.getElementById('builder-undo').addEventListener('click',()=>{checkpoint();if(cursor>0){documents=JSON.parse(history[--cursor]);selected=-1;render();}});
  document.getElementById('builder-redo').addEventListener('click',()=>{if(cursor<history.length-1){documents=JSON.parse(history[++cursor]);selected=-1;render();}});
  // Page layout library. Each card inserts validated, fully editable existing blocks.
  const gallery=document.getElementById('page-layout-gallery');
  if (gallery) {
    const h=(text,level='h2')=>({...newBlock('heading'),text,level});
    const p=text=>({...newBlock('text'),html:el('p','',text).outerHTML});
    const action=(text,url)=>({...newBlock('button'),text,url,appearance:{icon:'none'}});
    const section=(children,layout='stack',tone='plain')=>({...newBlock('section'),tone,appearance:{layout,surface:'standard',gap:24,padding_y:36},children});
    const picture=()=>({...newBlock('image'),alt:'Add an image',url:''});
    const layouts=[
      ['Editorial Story','A prominent headline, text and supporting image',()=>[h('The story begins here','h1'),p('Introduce the main idea behind your story.'),picture(),h('A closer look'),p('Share the context, analysis and key findings.'),action('Learn more','/contact')]],
      ['Research Project','Overview, method, findings and next steps',()=>[h('Research project','h1'),p('Summarize the research question and why it matters.'),section([h('Research objectives'),p('Describe the objectives and scope.')],'two'),h('Methodology'),p('Describe methods, sources and analytical procedures.'),h('Findings'),picture(),action('Get in touch','/contact')]],
      ['Academic Profile','Biography, research interests and contact',()=>[h('Researcher profile','h1'),section([picture(),section([h('About'),p('Brief academic biography and research focus.'),action('Contact','/contact')])],'two'),h('Research interests'),{...newBlock('list'),items:['Communication','Digital humanities','Computational methods']}]],
      ['Project Showcase','Visual introduction, highlights and projects',()=>[section([h('Explore our work','h1'),p('A collection of ongoing and completed projects.'),action('View projects','/projects')],'split','soft'),section([picture(),picture(),picture()],'three'),h('Our approach'),p('The methods and questions driving our research.')]],
      ['Landing Page','Hero, benefits, call to action and FAQ',()=>[section([h('Ideas deserve a home.','h1'),p('Explain the value of your work in one clear sentence.'),action('Get started','/contact')],'stack','soft'),section([h('Why it matters'),p('Describe your goals and intended audience.')],'two'),{...newBlock('faq'),items:[{question:'How does it work?',answer:'Add your answer here.'}]}]],
      ['Publication','Abstract, article sections and references',()=>[h('Publication title','h1'),p('Jane Doe, Joe Doe · Year · Publication'),h('Abstract'),p('Summarize the main contribution.'),h('Introduction'),p('Provide context and theoretical background.'),h('Methods'),p('Describe the research design.'),h('Results'),p('Explain the findings.'),h('References'),p('List cited works here.')]],
      ['Team & Lab','Mission, team cards and collaboration',()=>[h('Meet our team','h1'),p('Introduce your research group and its mission.'),{...newBlock('team'),items:[{photo:'',name:'Jane Doe',title:'Researcher',shape:'rectangle',orientation:'portrait',fit:'cover',zoom:1,focal_x:50,focal_y:50}]},h('Our mission'),p('What brings the group together?'),action('Collaborate with us','/contact')]],
      ['Minimal Portfolio','Simple introduction, gallery and contact',()=>[h('Selected work','h1'),p('A concise introduction to your portfolio.'),section([picture(),picture()],'two'),h('What I do'),p('Describe your work and expertise.'),action('Contact','/contact')]],
      ['FriPeri — Full Landing','A branded editorial landing with FriPeri logo, product showcase, rich color and flowing sections',()=>{
        const d=config.design || {};
        const navy='#142e52', violet='#50449f', turquoise='#6dd2d0', blush='#f7b1d6', pale='#f7f5ff';
        const branded=(children,style,background,opts={})=>({
          ...section(children,opts.layout || 'stack','custom'),
          background,foreground:opts.foreground || '#ffffff',
          appearance:{
            layout:opts.layout || 'stack',surface:'full',padding_y:opts.padding ?? 90,
            padding_x:30,gap:opts.gap || 32,content_width:1280,
            min_height:opts.height || 0,edge:opts.edge || 'wave',
            edge_color:opts.edgeColor || '#ffffff',landing_style:style,
            svg_pattern:opts.art || 'none',svg_primary:opts.primary || blush,
            svg_secondary:opts.secondary || turquoise,svg_opacity:opts.opacity || 60
          }
        });
        const intro=()=>({...h('Make space for your next idea.','h1'),
          appearance:{font_size:90,font_weight:'heavy',accent_color:turquoise,accent_style:'color_only'},
          accent:'Built with FriPeri.'});
        const card=(title,copy)=>({...section([h(title,'h3'),p(copy)],'stack','white'),
          appearance:{layout:'stack',padding_y:27,padding_x:23,gap:12,radius:22}});
        const logo=()=>({...newBlock('brand_logo'),align:'center',width:'wide'});
        return [
          branded([
            section([
              h('FRIPERI / VISUAL PUBLISHING','h3'),
              intro(),
              p('A beautiful home for your writing, research, projects and the ideas that matter. Build visually. Publish confidently. Make it yours.'),
              section([action('Explore the possibilities','/about'),action('Get in touch','/contact')],'actions')
            ]),
            logo()
          ],'hero',navy,{layout:'two',height:680,padding:110,art:'ribbons',primary:violet,secondary:turquoise,opacity:78,edgeColor:'#ffffff'}),
          branded([
            h('A new way to bring ideas online.','h2'),
            p('FriPeri brings flexible content blocks, thoughtful design controls and publishing tools into one approachable workspace.')
          ],'intro','#ffffff',{foreground:navy,edgeColor:pale,padding:110}),
          branded([
            h('Designed for the way you create.','h2'),
            p('Everything you need to move from an empty page to a distinctive website.'),
            section([
              card('Visual Page Builder','Create expressive pages by combining text, media, columns and responsive sections.'),
              card('Color Templates','Choose a harmonious palette and refine every detail to match your identity.'),
              card('Content Organization','Organize pages, posts and categories without losing control of your site.'),
              card('Media First','Bring your work to life with images, illustrations and multimedia content.'),
              card('Flexible Layouts','Start with ready-to-edit designs, then adapt every section to your needs.'),
              card('Publish with Confidence','Preview your content and adjust it before sharing with the world.')
            ],'three')
          ],'features',pale,{foreground:navy,padding:95,edgeColor:'#17243f'}),
          branded([
            section([
              h('One canvas. Endless possibilities.','h2'),
              p('Begin with a layout. Build your story block by block. Create something that feels unmistakably yours.'),
              action('See how it works','/about')
            ]),
            logo()
          ],'showcase','#17243f',{layout:'two',padding:95,art:'ribbons',primary:violet,secondary:blush,edgeColor:'#ffffff'}),
          branded([
            h('From first thought to published page.','h2'),
            p('A simple creative workflow.'),
            section([
              card('01 — Choose','Pick a starter layout or begin with a blank canvas.'),
              card('02 — Create','Add content blocks, images, actions and meaningful details.'),
              card('03 — Customize','Set the colors, typography and visual rhythm of the page.'),
              card('04 — Publish','Preview on different screens and publish when ready.')
            ],'two')
          ],'steps','#ffffff',{foreground:navy,padding:105,edgeColor:turquoise}),
          branded([
            h('For the curious. For the creative.','h2'),
            p('Publish articles, research updates, portfolios, project pages and personal stories. Your content should shape the site — not the other way around.'),
            section([action('Start with an idea','/contact')],'actions')
          ],'contrast',turquoise,{foreground:navy,padding:100,edgeColor:navy,art:'waves',primary:'#b5ecdd',secondary:'#ffffff'}),
          branded([
            h('Your ideas deserve a home.','h2'),
            p('Make a space that grows with your work, reflects your personality and welcomes your audience.'),
            section([action('Discover FriPeri','/about'),action('Contact us','/contact')],'actions'),
            logo()
          ],'closing',navy,{padding:105,edge:'wave',edgeColor:d.featureBg || '#f8fbf8',art:'ribbons',primary:violet,secondary:blush})
        ];
      }],
      ['Event & Workshop','A workshop announcement, program, speakers and registration',()=>[
        section([h('Join our upcoming event','h1'),p('Add the date, venue and a brief invitation to your workshop.'),action('Register interest','/contact')],'stack','soft'),
        h('What to expect'),p('Introduce the event, who it is for and what participants will learn.'),
        section([section([h('Session 1','h3'),p('Opening talk and introduction.')]),section([h('Session 2','h3'),p('Hands-on activities and discussion.')]),section([h('Session 3','h3'),p('Questions and closing.')])],'three'),
        h('Speakers'),{...newBlock('team'),items:[{photo:'',name:'Joe Doe',title:'Role or affiliation',shape:'rectangle',orientation:'portrait',fit:'cover',zoom:1,focal_x:50,focal_y:50}]},
        h('Event details'),p('Add time, location, accessibility and participation information.'),action('Ask a question','/contact')
      ]],
      ['Services & Solutions','Offerings, benefits, process and a contact call to action',()=>[
        section([h('Solutions built around your needs','h1'),p('Introduce your expertise and explain the outcomes you help visitors achieve.'),action('Start a conversation','/contact')],'split','soft'),
        h('What we offer'),
        section([section([h('Consulting','h3'),p('Explain the problems you help solve.')]),section([h('Analysis','h3'),p('Describe your analytical methods and deliverables.')]),section([h('Training','h3'),p('Outline workshops or knowledge-sharing activities.')])],'three'),
        h('How we work'),{...newBlock('list'),items:['Understand the question and goals','Choose the right approach','Deliver clear, actionable outcomes']},
        section([h('Let us talk about your project'),p('Share your goals and find out how we could collaborate.'),action('Contact','/contact')],'stack','soft')
      ]],
      ['Resources & Knowledge Hub','Curated guides, learning paths, downloads and FAQs',()=>[
        section([h('Explore our resources','h1'),p('A home for guides, methods, practical notes and useful materials.')],'stack','soft'),
        h('Start learning'),
        section([section([h('Getting started','h3'),p('Add an introductory guide and a link to its full page.'),action('Read guide','/about')]),section([h('Methods','h3'),p('Introduce your methodological resources.'),action('Learn more','/about')]),section([h('Tools','h3'),p('Showcase utilities and reusable materials.'),action('Explore tools','/about')])],'three'),
        h('Featured resources'),section([picture(),section([h('Resource spotlight','h3'),p('Highlight an especially useful publication, dataset or learning resource.')])],'two'),
        h('Frequently asked questions'),
        {...newBlock('faq'),items:[{question:'Where should I begin?',answer:'Choose a topic above and follow its introductory guide.'}]},
        action('Ask us','/contact')
      ]]
    ];

    // Palette-aware page layouts. Palette colors are local to the new blocks,
    // never changes the site's global Design settings.
    const paletteLibrary={
      'friperi-world':{name:'FriPeri World',dark:'#16263f',deep:'#20435b',primary:'#286e7a',accent:'#68b6b9',highlight:'#f2c14e',light:'#e5f2ee',paper:'#f8fbf8',warm:'#a5d9d5'},
      'scholarly-grove':{name:'Scholarly Grove',dark:'#172c2a',deep:'#294b46',primary:'#416d62',accent:'#729a88',highlight:'#b87657',light:'#e0e9db',paper:'#f8f7f0',warm:'#d6bc93'},
      'tidal-ember':{name:'Tidal Ember',dark:'#001219',deep:'#005f73',primary:'#0a9396',accent:'#94d2bd',highlight:'#ee9b00',light:'#e9d8a6',paper:'#f8faf7',warm:'#ca6702'},
      'ember-after-dark':{name:'Ember After Dark',dark:'#03071e',deep:'#370617',primary:'#9d0208',accent:'#e85d04',highlight:'#ffba08',light:'#fff2df',paper:'#fff9f3',warm:'#f48c06'},
      'sunlit-horizon':{name:'Sunlit Horizon',dark:'#092b49',deep:'#0d3b66',primary:'#0d3b66',accent:'#ee964b',highlight:'#f4d35e',light:'#faf0ca',paper:'#fffaf0',warm:'#f95738'},
      'electric-orchid':{name:'Electric Orchid',dark:'#240d49',deep:'#3a0ca3',primary:'#4361ee',accent:'#b5179e',highlight:'#4cc9f0',light:'#eae7ff',paper:'#f8f7ff',warm:'#f72585'}
    };
    const pagePalettes=[
      'tidal-ember','electric-orchid','scholarly-grove','tidal-ember',
      'sunlit-horizon','scholarly-grove','electric-orchid','sunlit-horizon',
      'friperi-world','ember-after-dark','tidal-ember','scholarly-grove'
    ];
    const decorated=(children,palette,options={})=>{
      const dark=options.dark??false;
      const bg=options.background||(dark?palette.dark:palette.paper);
      const textColor=options.text||(dark?'#ffffff':palette.dark);
      return {
        ...newBlock('section'),tone:'custom',background:bg,foreground:textColor,
        width:'wide',align:options.align||'left',children,
        appearance:{
          layout:options.layout||'stack',surface:'full',
          height_mode:options.hero?'viewport':'auto',
          vertical_align:options.vertical||'center',
          content_width:options.contentWidth||1240,
          padding_y:options.paddingY??(options.hero?98:82),padding_x:32,
          gap:options.gap??30,edge:options.edge||'flat',
          edge_color:options.edgeColor||(dark?palette.light:palette.paper),
          svg_pattern:options.art||'none',
          svg_primary:options.primary||palette.primary,
          svg_secondary:options.secondary||palette.accent,
          svg_opacity:options.opacity??70
        }
      };
    };
    const slogan=(title,level='h2',size=46,color)=>({
      ...h(title,level),width:'wide',
      ...(color?{foreground:color}:{}),
      appearance:{font_size:size,font_weight:'heavy'}
    });
    const copy=(value)=>p(value);
    const contrastText=hex=>{
      const rgb=hex.replace('#','').match(/.{2}/g).map(v=>parseInt(v,16)/255);
      const l=rgb.map(v=>v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      return l>.179?'#000000':'#ffffff';
    };
    const themedButton=(text,url,palette,outline=false)=>({
      ...action(text,url),appearance:{
        icon:'none',variant:outline?'outline':'solid',font_size:16,
        button_background:outline?palette.light:palette.primary,
        button_hover:palette.accent,button_text:outline?palette.dark:contrastText(palette.primary),
        button_hover_text:contrastText(palette.accent),radius:11,padding_x:28,padding_y:15,
        border_color:palette.accent,border_width:outline?2:0
      }
    });
    const actions=(palette,primary='Explore more',url='/about')=>({
      ...newBlock('section'),tone:'plain',width:'wide',
      appearance:{layout:'actions',surface:'standard',padding_y:0,padding_x:0,gap:15},
      children:[themedButton(primary,url,palette),themedButton('Get in touch','/contact',palette,true)]
    });
    const textStack=(heading,description,palette,cta)=>decorated([
      slogan(heading,'h2',36),copy(description),...(cta?[themedButton(cta,'/about',palette)]:[])
    ],palette,{background:palette.light,paddingY:34});
    const tile=(heading,description,palette)=>decorated([
      slogan(heading,'h3',24),copy(description)
    ],palette,{background:'#ffffff',paddingY:32,gap:14});
    const threeCards=(title,intro,items,palette)=>decorated([
      slogan(title,'h2',48),copy(intro),
      { ...newBlock('section'),width:'wide',tone:'plain',
        appearance:{layout:'three',surface:'standard',gap:20,padding_y:12,padding_x:0},
        children:items.map(([a,b])=>tile(a,b,palette))}
    ],palette,{background:palette.light,paddingY:90,edge:'wave',edgeColor:palette.paper});
    const twoColumns=(title,left,right,palette,flip=false)=>decorated([
      decorated([slogan(title,'h2',46),copy(left)],palette,{background:palette.paper,paddingY:24}),
      decorated([slogan('A closer look','h3',29),copy(right)],palette,{background:palette.light,paddingY:30})
    ],palette,{layout:flip?'reverse_split':'two',background:palette.paper,paddingY:90,gap:40});
    const closing=(title,subtitle,palette)=>decorated([
      slogan(title,'h2',60),copy(subtitle),actions(palette,'Start a conversation','/contact')
    ],palette,{dark:true,align:'center',paddingY:100,edge:'wave',edgeColor:palette.paper,
      art:'waves',primary:palette.primary,secondary:palette.accent});
    const hero=(title,tagline,palette,other=null,variant='two')=>decorated([
      decorated([
        {...slogan(title,'h1',82),accent:tagline,appearance:{
          font_size:82,font_weight:'heavy',accent_style:'color_only',accent_color:palette.highlight,accent_new_line:'yes'}},
        copy('Explore a distinctive approach to ideas, research and creative work.'),
        actions(palette)
      ],palette,{background:palette.dark,text:'#ffffff',paddingY:18,gap:24}),
      other||decorated([slogan('01 / Discover','h2',40),copy(tagline)],palette,{
        background:palette.deep,text:'#ffffff',paddingY:38})
    ],palette,{hero:true,dark:true,layout:variant,art:'ribbons',
      primary:palette.primary,secondary:palette.accent,edge:'wave',edgeColor:palette.paper,gap:55});
    const story=(name,palette)=>{
      const pattern=(title,tagline,mid,third,closingTitle)=>[
        hero(title,tagline,palette),
        twoColumns('A different perspective',mid,third,palette),
        threeCards('Explore the possibilities','A selection of thoughtful, editable content panels.',[
          ['Discover','Introduce a key idea or research question.'],
          ['Connect','Show relationships across your work.'],
          ['Create','Present findings in a compelling way.']
        ],palette),
        closing(closingTitle,'Bring your ideas together, and make the next step your own.',palette)
      ];
      switch(name){
        case 'Editorial Story': return [
          hero('Stories worth sharing.','Editorial Story',palette,decorated([
            slogan('Thoughtful writing.','h2',44),copy('A visual introduction for a feature article, long read or opinion piece.')
          ],palette,{background:palette.deep,text:'#ffffff',paddingY:45})),
          twoColumns('Context & perspective','Set the scene with a clear lead paragraph and an engaging introduction.',
            'Use the second column for complementary evidence, a pull quote or a featured illustration.',palette),
          threeCards('The story unfolds','Give every part of your story room to breathe.',[
            ['Background','Build the necessary context.'],['Insights','Highlight your most important observations.'],['Further reading','Offer a path for curious readers.']
          ],palette),closing('Every story matters.','Bring your editorial project to life.',palette)
        ];
        case 'Research Project': return [
          hero('Research that connects.','Project Overview',palette),
          twoColumns('Research questions','Describe your research objectives, hypothesis and context.',
            'Outline the methodology, data sources and analytical workflow.',palette,true),
          threeCards('Research framework','Three ways to present your project stages.',[
            ['01 / Collect','Document your sources and research material.'],
            ['02 / Analyze','Show the methods and instruments used.'],
            ['03 / Interpret','Translate findings into broader insights.']
          ],palette),closing('Discover the findings.','Share your research with the community.',palette)
        ];
        case 'Academic Profile': return [
          hero('Ideas shaped by inquiry.','Researcher Profile',palette,
            decorated([slogan('Research • Teaching • Collaboration','h2',34),copy('A space to introduce your academic journey.')],palette,
              {background:palette.deep,text:'#ffffff',paddingY:38})),
          twoColumns('About the researcher','Introduce your academic background, interests and affiliations.',
            'Describe the questions that guide your work and the collaborations that matter.',palette),
          threeCards('Areas of expertise','Use these cards for your main research domains.',[
            ['Research','Present ongoing and completed studies.'],['Publications','Highlight selected academic contributions.'],['Teaching','Introduce your courses and educational work.']
          ],palette),closing('Let us collaborate.','Connect through shared academic interests.',palette)
        ];
        case 'Project Showcase': return [
          hero('Work made visible.','Selected Projects',palette),
          threeCards('Featured work','Three fully editable project cards ready for your content.',[
            ['Project 01','Goals, methods and key outcomes.'],['Project 02','Research collaborations and impact.'],['Project 03','Creative explorations and experiments.']
          ],palette),
          twoColumns('Behind the process','Explain the choices and challenges that shaped your projects.',
            'Share data, visuals or a compelling result in this flexible second column.',palette,true),
          closing('Explore what comes next.','Your portfolio can grow with every new project.',palette)
        ];
        case 'Landing Page': return [
          hero('Build something remarkable.','Your Next Big Idea',palette),
          threeCards('Why choose us?','Explain three benefits clearly and confidently.',[
            ['Clarity','A message your visitors can understand.'],['Flexibility','Design that adapts to your goals.'],['Impact','A purposeful next step for your audience.']
          ],palette),
          twoColumns('Designed to make a difference','Tell people who you are, what you offer and why it matters.',
            'Place a supporting image or a customer story alongside your message.',palette),
          decorated([slogan('Questions, answered.','h2',44),{...newBlock('faq'),items:[
            {question:'How does this work?',answer:'Describe the process here.'},
            {question:'Where should I begin?',answer:'Explain the next step here.'}
          ]}],palette,{background:palette.paper,paddingY:84}),
          closing('Ready for the next step?','Invite visitors to explore, subscribe or get in touch.',palette)
        ];
        case 'Publication': return [
          hero('Knowledge deserves a voice.','Scholarly Publication',palette,
            decorated([slogan('Research article','h2',40),copy('Jane Doe, Joe Doe · Year · Journal or Publisher'),copy('DOI / Publication details')],palette,
              {background:palette.deep,text:'#ffffff',paddingY:44})),
          twoColumns('Abstract','Summarize the study, research objective and central argument.',
            'Keywords, context and an introduction to the theoretical contribution.',palette),
          threeCards('Key contributions','A visual summary for quick reading.',[
            ['Research question','Define what the study investigates.'],
            ['Methodology','Describe data and analytical procedures.'],
            ['Principal findings','Explain the main contribution.']
          ],palette),
          twoColumns('Methods & results','Present the sample, materials and procedures.',
            'Discuss evidence, limitations and the implications of the findings.',palette,true),
          decorated([slogan('References and further reading','h2',40),
            copy('Add the bibliography, research materials, supplementary files and related publications.')],
            palette,{background:palette.light,paddingY:85}),
          closing('Make research accessible.','Share your publication with a wider audience.',palette)
        ];
        case 'Team & Lab': return [
          hero('Curiosity is collaborative.','Our Research Team',palette),
          threeCards('Meet the disciplines','Introduce the people and expertise behind your research group.',[
            ['Communication','Understand social and cultural interaction.'],
            ['Computational methods','Explore evidence with transparent analytical tools.'],
            ['Humanities','Interpret the wider meaning of research findings.']
          ],palette),
          twoColumns('Our approach','Tell the story of how your team works across disciplines.',
            'Describe the collaborations, facilities and research directions you are building.',palette),
          closing('Work with our team.','New ideas grow through collaboration.',palette)
        ];
        case 'Minimal Portfolio': return [
          hero('A collection of ideas.','Selected Work',palette),
          twoColumns('Selected projects','Create a focused introduction to your strongest work.',
            'Use the second column for your process, services or a visual gallery.',palette,true),
          threeCards('What I create','Highlight your strengths with a distinctive visual rhythm.',[
            ['Design','Explain your visual approach.'],['Research','Show the questions you investigate.'],['Development','Share what you have built.']
          ],palette),
          closing('Let us make something.','Get in touch about your next collaboration.',palette)
        ];
        case 'Event & Workshop': return [
          hero('Gather. Learn. Connect.','Event & Workshop',palette),
          twoColumns('What to expect','Describe the theme, audience and key event information.',
            'Present schedule, location, admission and accessibility details.',palette),
          threeCards('The program','A clear and editable three-part event agenda.',[
            ['01 / Welcome','Introductions and an opening presentation.'],
            ['02 / Workshop','Hands-on exploration and discussion.'],
            ['03 / Connect','Questions, networking and next steps.']
          ],palette),
          closing('Join the conversation.','Invite visitors to register or ask a question.',palette)
        ];
        case 'Services & Solutions': return [
          hero('Better questions. Better solutions.','What We Offer',palette),
          threeCards('Expertise in action','Present your services as three clear solutions.',[
            ['Consulting','Define needs and identify opportunities.'],['Analysis','Explore data and draw meaningful conclusions.'],['Training','Build skills through hands-on learning.']
          ],palette),
          twoColumns('How we work','We begin by understanding the people and questions involved.',
            'Then we develop a tailored methodology, communicate progress and deliver outcomes.',palette,true),
          closing('Let us work together.','Turn your next challenge into a clear plan.',palette)
        ];
        case 'Resources & Knowledge Hub': return [
          hero('Discover. Learn. Apply.','Knowledge Hub',palette),
          threeCards('Browse the library','Help visitors find the right resource.',[
            ['Guides','A clear path for beginners.'],['Methods','Transparent research and analysis techniques.'],['Tools','Practical resources to support the work.']
          ],palette),
          twoColumns('Featured resource','Introduce a useful publication, dataset or tutorial.',
            'Provide background, prerequisites and suggestions for further study.',palette),
          closing('Keep exploring.','Knowledge grows when it is shared.',palette)
        ];
      }
      return pattern('Explore your ideas.','Welcome','Describe the context.','Develop your perspective.','Stay connected.');
    };
    // Distinct page compositions, not merely different palettes on a shared hero.
    function distinctPage(name,q){
      const band=(children,opts={})=>decorated(children,q,{paddingY:48,gap:18,...opts});
      const title=(value,size=52,align='left')=>({...slogan(value,'h1',size),align});
      const para=(value,align='left')=>({...copy(value),align});
      const label=value=>({...slogan(value,'h3',18),foreground:q.primary});
      const pic=alt=>({...picture(),alt,width:'wide',appearance:{width_mode:'full',fit:'cover'}});
      const btn=(value,url='/contact')=>themedButton(value,url,q);
      const cards=(entries,layout='three')=>band(entries.map(([a,b])=>band([slogan(a,'h3',25),copy(b)],{background:'#ffffff',paddingY:24,gap:10})),{layout,background:q.light,paddingY:28,gap:18});
      const intro=(eyebrow,headline,description)=>[label(eyebrow),title(headline),para(description)];
      const contact=()=>band([slogan('Let us connect.','h2',32),para('Questions, ideas and collaborations are welcome.'),btn('Get in touch')],{background:q.light,align:'center',paddingY:36});
      switch(name){
        case 'Editorial Story':return [
          band([label('EDITORIAL / FEATURE'),title('Stories worth sharing.',76),para('A thoughtful perspective on ideas, people and the world around us.'),para('By Jane Doe · Reading time')],{background:q.paper,contentWidth:900,paddingY:65}),
          band([pic('Featured editorial photograph')],{background:q.light,paddingY:12}),
          band([slogan('Context & perspective','h2',36),copy('Introduce the story with a clear lead and develop your argument in the following paragraphs.'),{...newBlock('quote'),text:'A memorable idea deserves room to breathe.',attribution:'Jane Doe'},copy('Continue the narrative, evidence and observations.')],{contentWidth:820}),
          contact()
        ];
        case 'Research Project':return [
          band([...intro('RESEARCH / PROJECT','Research that connects.','Present the question, the scope and the people behind the research.'),btn('Project information','/about')],{dark:true,art:'grid',paddingY:56}),
          band([{...newBlock('stats'),width:'wide',items:[{value:'01',label:'Research question'},{value:'02',label:'Data & methods'},{value:'03',label:'Findings'}],appearance:{columns:3,gap:18}}],{background:q.light,paddingY:24}),
          band([slogan('Research objectives'),copy('Outline the objectives and research context.')]),
          cards([['Collect','Document sources and research material.'],['Analyze','Describe analytical methods.'],['Interpret','Present results and implications.']]),
          contact()
        ];
        case 'Academic Profile':return [
          band([band([pic('Academic profile photograph')],{background:q.light,paddingY:20}),band([...intro('ACADEMIC PROFILE','Joe Doe','Affiliation · Research interests · Academic biography'),btn('Contact')],{paddingY:20})],{layout:'split',paddingY:42}),
          band([slogan('Research interests'),{...newBlock('list'),items:['Research area one','Research area two','Research area three']}],{background:q.light}),
          band([slogan('Selected publications'),copy('Doe, J., & Doe, J. Year. Publication title. Journal or publisher.'),copy('Add further publications and DOI links.')]),
          contact()
        ];
        case 'Project Showcase':return [
          band([title('Work made visible.',64,'center'),para('Selected projects, experiments and creative work.','center')],{align:'center',paddingY:45}),
          band(['Project 01','Project 02','Project 03'].map(x=>band([pic(x+' screenshot'),slogan(x,'h3',25),copy('Describe the project and its outcomes.')],{background:'#ffffff',paddingY:16,gap:12})),{layout:'three',background:q.light,paddingY:24}),
          band([pic('Featured project'),band([slogan('Behind the process'),copy('Tell the story of how your work was developed.'),btn('Explore more','/about')],{paddingY:20})],{layout:'two'}),
          contact()
        ];
        case 'Landing Page':return [
          band([title('Build something remarkable.',76,'center'),para('One clear idea. A meaningful next step.','center'),{...btn('Get started'),align:'center'}],{dark:true,align:'center',art:'waves',paddingY:85}),
          cards([['Clarity','A message people understand.'],['Flexibility','Adapt to your goals.'],['Impact','Make the next step meaningful.']]),
          band([slogan('Questions, answered.'),{...newBlock('faq'),items:[{question:'How does it work?',answer:'Explain the process.'},{question:'Where should I begin?',answer:'Describe the next step.'}]}]),
          contact()
        ];
        case 'Publication':return [
          band([label('SCHOLARLY ARTICLE'),title('Publication title',60),para('Author names · Year · Journal or publisher'),para('DOI / Publication details'),{...newBlock('divider'),appearance:{padding_top:8,padding_bottom:8}}],{contentWidth:900,paddingY:38}),
          band([slogan('Abstract','h2',34),copy('Summarize the research objective, methodology and principal findings.'),copy('Keywords: research, methods, evidence')],{contentWidth:900,background:q.light,paddingY:30}),
          band(['Introduction','Methods','Results','Discussion','References'].flatMap(x=>[slogan(x,'h2',30),copy('Add the relevant scholarly text, evidence and references here.')]),{contentWidth:900,paddingY:40}),
          band([btn('Request information')],{contentWidth:900,paddingY:24})
        ];
        case 'Team & Lab':return [
          band([title('Curiosity is collaborative.',58,'center'),para('Meet the people and disciplines behind our research.','center')],{background:q.light,align:'center',paddingY:40}),
          band([{...newBlock('team'),appearance:{direction:'vertical',style:'classic',columns:3,photo_width:180,gap:24},items:['Lead researcher','Researcher','Research assistant'].map((x,i)=>({photo:'',name:i%2?'Joe Doe':'Jane Doe',title:x,bio:'Add a short biography.',shape:'rectangle',orientation:'portrait',fit:'cover',zoom:1,focal_x:50,focal_y:50}))}],{paddingY:30}),
          band([slogan('Our mission'),copy('Describe the shared questions and collaborative approach of your group.')],{dark:true}),
          contact()
        ];
        case 'Minimal Portfolio':return [
          band([label('INDEPENDENT WORK'),title('A collection of ideas.',72),para('A selection of work in research, design and development.')],{background:q.paper,paddingY:50}),
          band([pic('Featured work'),pic('Second project')],{layout:'two',paddingY:12,gap:16}),
          band([pic('Third project'),pic('Fourth project'),pic('Fifth project')],{layout:'three',paddingY:12,gap:16}),
          band([slogan('About my work','h2',30),copy('Introduce your interests and approach.'),btn('Contact')],{paddingY:35})
        ];
        case 'Event & Workshop':return [
          band([band([label('UPCOMING EVENT'),title('Gather. Learn. Connect.',62),copy('A workshop for sharing ideas and developing new skills.'),btn('Register interest')],{dark:true,paddingY:25}),band([slogan('DATE / VENUE','h3',22),slogan('Add event date','h2',36),copy('Location · Time · Registration information')],{background:q.light,paddingY:25})],{layout:'reverse_split',dark:true,paddingY:44}),
          band([slogan('Program'),...['Welcome','Workshop','Discussion'].map((x,i)=>band([slogan('0'+(i+1)+' / '+x,'h3',23),copy('Add session time and description.')],{layout:'two',background:q.light,paddingY:16}))]),
          band([slogan('Speakers'),copy('Introduce the speakers and their affiliations.')]),
          contact()
        ];
        case 'Services & Solutions':return [
          band([title('Better questions. Better solutions.',60),para('Expertise that helps you move from questions to outcomes.'),btn('Start a conversation')],{background:q.light,paddingY:45}),
          cards([['Consulting','Define needs and opportunities.'],['Analysis','Explore evidence and findings.'],['Training','Develop practical skills.']]),
          band([slogan('How we work'),{...newBlock('list'),ordered:true,items:['Understand your needs','Choose an approach','Deliver clear outcomes']}],{paddingY:40}),
          band([slogan('Let us work together.'),btn('Contact')],{dark:true,align:'center'})
        ];
        case 'Resources & Knowledge Hub':return [
          band([title('Discover. Learn. Apply.',58,'center'),para('Guides, tools, datasets and practical resources.','center')],{dark:true,align:'center',paddingY:42}),
          cards([['Guides','Start learning.'],['Methods','Explore approaches.'],['Tools','Find reusable utilities.']]),
          band([slogan('Featured resources'),...['Dataset or corpus','Documentation','Tutorial'].map(x=>band([slogan(x,'h3',23),copy('Describe the resource and how to access it.'),btn('Learn more','/about')],{background:q.paper,paddingY:18,gap:10}))],{background:q.light}),
          band([slogan('Frequently asked questions'),{...newBlock('faq'),items:[{question:'Where should I begin?',answer:'Choose a topic above.'}]}]),
          contact()
        ];
      }
      return story(name,q);
    }
    // Complete, editable demonstration sites. All metrics and organizations below
    // are illustrative unless they describe FriPeri's actual block capabilities.
    function completeSite(name,q){
      const band=(id,children,opts={})=>({...decorated(children,q,{paddingY:48,gap:20,...opts}),anchor:id,editor_name:id.replaceAll('-',' ')});
      const card=(children,opts={})=>({...decorated(children,q,{background:'#ffffff',paddingY:24,gap:12,...opts}),appearance:{...decorated([],q,{paddingY:24,gap:12,...opts}).appearance,surface:'standard',radius:16}});
      const head=(s,size=48,level='h2',align='left')=>({...slogan(s,level,size),align});
      const text=(s,align='left')=>({...p(s),align});
      const link=(s,url='#')=>themedButton(s,url,q);
      const icon=(name)=>({...newBlock('icon'),icon_name:name,align:'left',appearance:{icon_size:38,icon_color:q.primary,background_mode:'none'}});
      const stat=(items,columns=3)=>({...newBlock('stats'),width:'wide',align:'center',items:items.map(([value,label])=>({value,label})),appearance:{columns,count_up:'yes',value_color:q.primary,value_size:48,label_color:q.dark,gap:18,padding:18,card_background:'#ffffff'}});
      const chart=(title,type,items)=>({...newBlock('chart'),width:'wide',title,chart_type:type,legend:true,show_values:true,chart_data:items.map(([label,value],i)=>({label,value,color:[q.primary,q.accent,q.highlight,q.deep,q.warm][i%5]}))});
      const table=(rows,caption='')=>({...newBlock('table'),width:'wide',header:true,rows,caption,appearance:{header_background:q.deep,header_color:'#ffffff',cell_background:'#ffffff',cell_color:q.dark}});
      const grid=(children,layout='three')=>card(children,{layout,background:q.light,paddingY:18,gap:18});
      const faq=items=>({...newBlock('faq'),items:items.map(([question,answer])=>({question,answer}))});
      const feature=(symbol,title,description)=>card([icon(symbol),head(title,26,'h3'),text(description)]);
      const full=(id,children,opts={})=>band(id,children,{hero:true,paddingY:68,...opts});
      switch(name){
        case 'FriPeri — One Page Landing':return [
          full('welcome',[
            card([{...head('Make space for your next idea.',72,'h1'),accent:'Build with FriPeri.',appearance:{font_size:72,font_weight:'heavy',accent_color:q.highlight,accent_new_line:'yes'}},text('A visual publishing framework for independent creators, researchers and teams. Shape every page, share your work and keep control of your website.'),link('Discover the builder','#features')],{background:q.dark,text:'#ffffff'}),
            {...newBlock('brand_logo'),align:'center',width:'wide'}
          ],{dark:true,layout:'two',art:'orbits',opacity:30}),
          full('features',[head('Everything you need to create.',50,'h2','center'),text('From a blank canvas to a published page — without losing your own visual identity.','center'),grid([
            feature('layers','Visual composition','Build with editable sections, content blocks and responsive layouts.'),
            feature('image','Reusable media','Choose existing images from your media library instead of uploading them again.'),
            feature('bar-chart','Data storytelling','Show numbers, comparisons and datasets with statistics, charts and tables.')
          ]),link('See the data blocks','#data')],{background:q.light}),
          full('data',[head('Give your data a voice.',48),text('Illustrative content below demonstrates the three data presentation blocks.'),stat([['20','Example block types'],['3','Chart formats'],['100%','Editable demo content']]),grid([chart('Sample publishing activity','column',[['Jan',12],['Feb',19],['Mar',25],['Apr',32]]),chart('Example content mix','pie',[['Research',45],['Writing',30],['Projects',25]])],'two')],{background:q.paper,paddingY:42}),
          full('compare',[head('One workspace. Many possibilities.',48),table([['Capability','Use it for'],['Pages & layouts','Landing pages, profiles and project sites'],['Statistics & charts','Illustrating findings and progress'],['Media library','Reusing uploaded images'],['Access management','Controlling protected directories']]),text('Create a page, personalize the blocks, preview and publish.'),link('Explore questions','#questions')],{background:q.light}),
          full('questions',[head('Your questions, answered.',48),faq([['Do I need to code?','The visual builder lets you assemble and style pages with editable blocks.'],['Can I reuse images?','Yes, choose existing images through the Media Library.'],['Can I publish research data?','Use tables, statistics and charts to present selected data.']]),link('Back to the beginning','#welcome')],{background:q.paper}),
          full('start',[head('Your ideas deserve a home.',64,'h2','center'),text('Start with a layout and make it your own.','center'),{...newBlock('brand_logo'),align:'center'},link('Back to top','#welcome')],{dark:true,align:'center',art:'waves',opacity:35})
        ];
        case 'Analytics Dashboard':return [
          band('overview',[head('Research operations dashboard',48,'h1'),text('DEMO DATA · Quarterly overview · All figures are illustrative.'),stat([['128','Documents'],['42','Datasets'],['86%','Reviewed'],['12','Active projects']],4)],{background:q.light,paddingY:30,vertical:'start'}),
          band('performance',[head('Activity & distribution',32),grid([chart('Monthly documents','column',[['Jan',18],['Feb',24],['Mar',31],['Apr',39],['May',45],['Jun',52]]),chart('Resource mix','pie',[['Corpus',50],['Images',30],['Reports',20]])],'two')],{paddingY:24}),
          band('progress',[grid([chart('Work by project','bar',[['FriPeri',84],['TS Corpus',65],['LexiTR',48]]),table([['Project','Owner','Progress'],['FriPeri','Jane Doe','84%'],['TS Corpus','Joe Doe','65%'],['LexiTR','Jane Doe','48%']],'Illustrative workstream tracker')],'two')],{paddingY:24}),
          band('notes',[{...newBlock('callout'),title:'Reporting note',text:'This is an editable demonstration dashboard, not a live analytics connection.',appearance:{accent_side:'left',accent_color:q.primary,accent_width:5,background_color:q.light,padding:20}}],{paddingY:20})
        ];
        case 'Research Project':return [
          band('project',[head('Mapping the language of change',58,'h1'),text('TS Corpus / Demonstration research project'),text('How do public narratives change as communities respond to major events? This sample project illustrates a reproducible corpus-based workflow.'),link('Explore the findings','#findings')],{dark:true,art:'grid',opacity:22}),
          band('method',[head('From evidence to insight',40),grid([feature('database','Collect','Build a documented collection of public texts.'),feature('gear','Analyze','Normalize, tokenize and compare linguistic patterns.'),feature('journal-text','Interpret','Connect quantitative observations with close reading.')])],{background:q.light}),
          band('findings',[head('Illustrative findings',42),stat([['12,000','Sample documents'],['4','Themes'],['6','Time periods']]),chart('Example theme distribution','bar',[['Support',42],['Information',31],['Response',18],['Other',9]]),table([['Stage','Output'],['Collection','Document inventory'],['Analysis','Frequency tables'],['Interpretation','Annotated findings']])],{paddingY:36}),
          band('limitations',[head('Transparency & limitations',34),text('The numbers above are synthetic examples. Replace them with verified project data before publication.'),link('Contact the team','/contact')],{background:q.light})
        ];
        case 'Academic Profile':return [
          band('profile',[card([icon('mortarboard'),head('Joe Doe',54,'h1'),text('Researcher · Language and digital society'),text('An illustrative academic profile focused on how language, data and technology intersect.'),link('Get in touch','/contact')]),card([head('Research interests',30),{...newBlock('list'),items:['Corpus-based language research','Digital communication','Computational methods']},head('Open to collaboration',24,'h3'),text('Research visits, joint projects and interdisciplinary discussions.')],{background:q.light})],{layout:'two',paddingY:52}),
          band('publications',[head('Selected work',40),table([['Year','Topic','Format'],['2026','Language and public narratives','Working paper'],['2025','Corpus design principles','Research note'],['2024','Digital text analysis','Workshop']],'Illustrative bibliography — replace with verified publications.')],{background:q.light}),
          band('teaching',[head('Teaching & research',36),grid([feature('book','Teaching','Applied language research and text analysis.'),feature('code-slash','Methods','Reproducible workflows and open tools.'),feature('people','Collaboration','Shared questions across disciplines.')])]),
          band('contact',[head('Let us connect.',36),text('For academic enquiries and research collaborations.'),link('Contact','/contact')],{dark:true})
        ];
        case 'Event & Workshop':return [
          band('event',[card([head('Working with language data',58,'h1'),text('A sample one-day practical workshop for researchers and students.'),link('View the program','#program')],{background:q.dark,text:'#ffffff'}),card([icon('calendar'),head('One-day workshop',34),text('Example schedule · 09:30–16:30'),text('Bring a laptop and curiosity. Replace the date and venue before publishing.')],{background:q.light})],{dark:true,layout:'two',art:'diagonals',opacity:25}),
          band('program',[head('Program',42),table([['Time','Session'],['09:30','Welcome and research questions'],['10:00','Building a text collection'],['11:30','Exploring frequency and context'],['13:30','Visualizing results'],['15:30','Discussion and next steps']])],{paddingY:35}),
          band('outcomes',[head('What you will practice',40),grid([feature('database','Prepare','Organize and document a dataset.'),feature('search','Explore','Find patterns and inspect context.'),feature('bar-chart','Present','Build clear tables and graphics.')])],{background:q.light}),
          band('registration',[head('Participation',36),faq([['Who is it for?','Anyone beginning a text-based research project.'],['What should I bring?','A laptop and a small text dataset.']]),link('Register interest','/contact')],{paddingY:35})
        ];
        case 'Resources & Knowledge Hub':return [
          band('library',[head('Language Resources',58,'h1'),text('A practical resource hub for text analysis, corpora and reproducible research.'),link('Browse the collection','#collection')],{background:q.light,art:'dots',opacity:20}),
          band('collection',[head('Browse by topic',38),grid([feature('book','Guides','Step-by-step approaches to preparing text.'),feature('database','Datasets','Documented collections and sample data.'),feature('code-slash','Tools','Reusable scripts and analytical utilities.')])]),
          band('catalogue',[head('Resource catalogue',38),table([['Resource','Category','Access'],['Corpus preparation checklist','Guide','Example'],['Token frequency sample','Dataset','Example'],['Text cleaning workflow','Tool','Example'],['Visual analysis primer','Guide','Example']]),text('All catalogue entries are illustrative and can be replaced with real links and resources.')],{background:q.light}),
          band('help',[head('Find your starting point',36),faq([['New to corpus analysis?','Begin with the preparation checklist and a small collection.'],['Working with your own data?','Document its source, structure and processing choices.']]),link('Ask a question','/contact')])
        ];
      }
      return null;
    }
    // Premium layouts are composed exclusively of regular, editable blocks.
    function premiumPage(kind,q){
      const H=(value,size=44,level='h2',align='left',color)=>({...slogan(value,level,size,color),align});
      const P=(value,align='left')=>({...p(value),align});
      const B=(value,url,outline=false)=>({...themedButton(value,url,q,outline),align:'center'});
      const S=(id,children,opts={},overrides={})=>({...decorated(children,q,{paddingY:56,gap:22,...opts}),anchor:id,editor_name:id.replaceAll('-',' '),appearance:{...decorated([],q,{paddingY:56,gap:22,...opts}).appearance,mobile_padding_x:20,mobile_padding_y:32,mobile_gap:18,...overrides}});
      const C=(children,opts={},overrides={})=>({...decorated(children,q,{background:q.paper,paddingY:24,gap:12,...opts}),appearance:{...decorated([],q,{paddingY:24,gap:12,...opts}).appearance,surface:'standard',radius:18,padding_x:24,mobile_padding_x:16,mobile_padding_y:20,...overrides}});
      const grid=(children,first=60,second=40)=>C(children,{layout:'custom',background:q.paper,paddingY:0,gap:18},{grid_columns:2,grid_first:first,grid_second:second,padding_x:0,mobile_layout:'stack'});
      const row=(children)=>({...presetSection(children,'actions','plain',{padding_x:0,padding_y:0,gap:12,mobile_layout:'stack'}),align:'center'});
      const card=(icon,title,body,style='soft')=>({...newBlock('callout'),title,text:body,card_icon:icon,align:'left',width:'wide',appearance:{card_style:style,card_align:'left',card_min_height:200,card_hover:'lift',accent_side:'none',background_color:style==='filled'?q.deep:q.light,title_color:style==='filled'?'#ffffff':q.dark,body_color:style==='filled'?'#ffffff':q.dark,icon_color:style==='filled'?q.highlight:q.primary,icon_size:34,icon_frame:'rounded',icon_background:style==='filled'?q.dark:'#ffffff',title_size:26,body_size:16,padding:24,radius:18}});
      const stats=(items,style='band')=>({...newBlock('stats'),width:'wide',align:'center',items:items.map(([value,label,icon])=>({value,label,icon:icon||'',prefix:'',suffix:''})),appearance:{stats_style:style,stats_align:'center',columns:items.length,value_size:48,value_color:q.primary,label_color:q.dark,card_background:q.paper,gap:12,padding:18,mobile_columns:'two',count_up:'no'}});
      const art=(alt,shape='default')=>({...newBlock('image'),width:'wide',alt,appearance:{width_mode:'full',ratio:'four_three',fit:'cover',image_shape:shape,backplate:'solid',backplate_color:q.accent,backplate_x:12,backplate_y:12,image_mobile:'reset',radius:18}});
      const end=(title,body)=>S('contact',[H(title,48,'h2','center'),P(body,'center'),row([B('Contact us','/contact'),B('Explore more','/about',true)])],{background:q.light,align:'center',art:'waves',opacity:20},{padding_y:72,edge_top_shape:'wave',edge_top_color:q.paper,edge_top_height:35});
      // Edge-to-edge color panels, using native Section grids with zero gutters.
      const panel=(children,bg,opts={})=>C(children,{background:bg,text:contrastText(bg),align:opts.align||'center',paddingY:40,gap:14},{radius:0,padding_x:28,min_height:opts.height||420,vertical_align:'center',edge:'flat',mobile_min_height:260,mobile_padding_x:24,mobile_padding_y:36,...opts.appearance});
      const colorHead=(value,bg,size=48,level='h2')=>H(value,size,level,'center',contrastText(bg));
      const colorButton=(value,url,bg)=>({...B(value,url),appearance:{...B(value,url).appearance,button_background:contrastText(bg),button_text:bg,button_hover:bg,button_hover_text:contrastText(bg),border_width:1,border_color:contrastText(bg),hover_effect:'color'}});
      const flush=(id,children,weights,extra={})=>S(id,children,{layout:'custom',background:q.paper,paddingY:0,gap:0},{surface:'full',radius:0,padding_x:0,padding_y:0,gap:0,content_width:1920,grid_columns:weights.length,grid_first:weights[0],grid_second:weights[1],grid_third:weights[2]||30,grid_align:'stretch',mobile_layout:'stack',mobile_gap:0,mobile_padding_x:0,mobile_padding_y:0,...extra});
      if(kind==='chromatic'){
        const violet='#3f119c',cyan='#46c4e0',magenta='#b41491';
        return [
          flush('welcome',[
            panel([colorHead('Ideas in full color.',violet,58,'h1'),P('Build your next idea with FriPeri.','center'),colorButton('Explore','#projects',violet)],violet,{height:620,appearance:{height_mode:'viewport',mobile_min_height:320}}),
            panel([colorHead('At a glance',cyan,30),{...stats([['100+','Example users'],['50+','Example projects']],'minimal'),appearance:{stats_style:'minimal',stats_align:'center',columns:1,value_size:58,value_color:'#301078',label_color:'#24134c',gap:12,padding:0,count_up:'no'}},P('Illustrative figures.','center')],cyan,{height:620,appearance:{height_mode:'viewport',mobile_min_height:280}}),
            panel([{...newBlock('brand_logo'),width:'wide',align:'center'},colorHead('Create without limits.',magenta,32),colorButton('Get in touch','/contact',magenta)],magenta,{height:620,appearance:{height_mode:'viewport',mobile_min_height:320}})
          ],[1,1,1],{tablet_layout:'three'}),
          flush('projects',[
            panel([colorHead('FriPeri','#f4eafa',38),P('Visual publishing and flexible layouts.','center')],'#f4eafa',{height:280}),
            panel([colorHead('TS Corpus','#14263f',38),P('Explore corpus-based research.','center')],'#14263f',{height:280}),
            panel([colorHead('LexiTR','#c6f0e4',38),P('Discover lexical resources.','center')],'#c6f0e4',{height:280})
          ],[1,1,1],{tablet_layout:'three'}),
          end('Make something distinctive.','Shape the next page around your ideas.')
        ];
      }
      if(kind==='color-editorial'){
        const ink='#182b2b',lime='#d9ed75',peach='#ffbd91',cream='#fff4e8';
        return [
          flush('welcome',[
            panel([colorHead('Language. Data. Ideas.',ink,76,'h1'),P('A creative research portfolio by Joe Doe.','center'),colorButton('Selected work','#work',ink)],ink,{height:650,appearance:{height_mode:'viewport',mobile_min_height:360}}),
            C([panel([colorHead('01 / TS Corpus',lime,36),P('Language in context.','center')],lime,{height:300}),panel([colorHead('02 / LexiTR',peach,36),P('Words, patterns and discovery.','center')],peach,{height:300})],{background:cream,paddingY:0,gap:0},{radius:0,padding_x:0,padding_y:0,gap:0,mobile_padding_x:0,mobile_padding_y:0,mobile_gap:0})
          ],[62,38],{tablet_layout:'two'}),
          flush('work',[
            panel([colorHead('Selected work',peach,42),P('Research, design and development.','center')],peach,{height:340}),
            panel([colorHead('FriPeri',cream,52),P('A space for visual publishing.','center'),colorButton('Explore','/about',cream)],cream,{height:340}),
            panel([colorHead('03',lime,72),P('Illustrative project collection.','center')],lime,{height:340})
          ],[25,50,25],{tablet_layout:'three'}),
          flush('contact',[
            panel([colorHead('Let us collaborate.',lime,48),P('Research visits, shared ideas and new projects.','center')],lime,{height:240}),
            panel([colorHead('Joe Doe',ink,36),colorButton('Contact us','/contact',ink)],ink,{height:240})
          ],[65,35])
        ];
      }
      if(kind==='product')return [
        S('welcome',[C([H('Ideas deserve a home.',72,'h1','left','#ffffff'),P('Build your next website with FriPeri.'),B('Explore the builder','#features')],{background:q.dark,text:'#ffffff'},{padding_x:18}),{...newBlock('brand_logo'),width:'wide',align:'center'}],{dark:true,hero:true,layout:'custom',art:'orbits',opacity:24},{grid_columns:2,grid_first:58,grid_second:42,mobile_layout:'stack',mobile_min_height:0,height_mode:'viewport',edge_bottom_shape:'diagonal',edge_bottom_color:q.paper,edge_bottom_height:48}),
        S('features',[H('One canvas. Many possibilities.',52),grid([card('layers','Visual composition','Arrange editable sections and blocks.','filled'),C([card('image','Media library','Reuse your images.'),card('bar-chart','Data storytelling','Present statistics and charts.')],{paddingY:0,gap:12},{padding_x:0})],64,36)],{background:q.paper}),
        S('workflow',[H('From idea to publication.',46),stats([['01','Create','palette'],['02','Customize','gear'],['03','Publish','check-circle']],'cards')],{background:q.light},{edge_top_shape:'curve',edge_top_color:q.paper,edge_top_height:28}),
        end('Make your next idea visible.','Create a page that reflects your work.')
      ];
      if(kind==='research')return [
        S('overview',[C([H('Explore language through evidence.',68,'h1','left','#ffffff'),P('TS Corpus / Illustrative research portal'),B('Explore the resources','#resources')],{background:q.deep,text:'#ffffff'}),C([H('Data at a glance',30),stats([['12K','Example texts'],['4','Sample themes']],'minimal'),P('All figures are illustrative.')],{background:q.paper})],{dark:true,layout:'custom',art:'grid',opacity:18},{grid_columns:2,grid_first:65,grid_second:35,mobile_layout:'stack'}),
        S('resources',[H('From corpus to insight',48),C([card('database','Collections','Organize and document your data.'),card('search','Search','Explore patterns and context.'),card('graph-up','Analysis','Communicate findings clearly.')],{layout:'three',paddingY:0},{padding_x:0,mobile_layout:'stack',tablet_layout:'two'})],{background:q.paper}),
        S('methods',[H('A transparent research workflow',42),grid([C([H('Collect. Analyze. Interpret.',36),P('Describe sources, methods and limitations.')],{background:q.light}),{...newBlock('chart'),width:'wide',chart_type:'column',title:'Illustrative distribution',legend:true,show_values:true,chart_data:[{label:'A',value:42,color:q.primary},{label:'B',value:31,color:q.accent},{label:'C',value:18,color:q.warm}]}],45,55)],{background:q.light}),
        end('Research grows through collaboration.','Share your questions and research ideas.')
      ];
      if(kind==='lexicon')return [
        S('welcome',[H('LexiTR',88,'h1','center'),H('Discover the structure of language.',42,'h2','center'),P('A demonstration resource portal for lexical exploration.','center'),row([B('Browse resources','#resources'),B('About','/about',true)])],{background:q.light,align:'center',art:'dots',opacity:22},{padding_y:90,edge_bottom_shape:'double_wave',edge_bottom_color:q.paper,edge_bottom_secondary:q.accent,edge_bottom_height:42}),
        S('resources',[H('Explore the collection',48),grid([card('book','Lexical resources','Browse documented resources and examples.','filled'),C([card('database','Datasets','Explore sample collections.'),card('code-slash','Tools','Discover reusable workflows.')],{paddingY:0},{padding_x:0})],58,42)],{background:q.paper}),
        S('guide',[H('A practical starting point',40),{...newBlock('table'),width:'wide',header:true,caption:'Illustrative resource catalogue',rows:[['Resource','Type'],['Lexical frequency','Dataset'],['Corpus preparation','Guide'],['Text analysis','Tool']],appearance:{header_background:q.deep,header_color:'#ffffff',cell_background:q.paper,cell_color:q.dark}}],{background:q.light}),
        end('Keep exploring.','Find the resources that support your next project.')
      ];
      return [
        S('profile',[C([H('Jane Doe',76,'h1'),P('Researcher · Language and digital society'),P('An illustrative academic portfolio exploring language, data and culture.'),B('Get in touch','/contact')],{background:q.paper},{padding_x:20}),art('Add a portrait of Jane Doe','arch')],{background:q.light,layout:'custom'},{grid_columns:2,grid_first:65,grid_second:35,mobile_layout:'stack',padding_y:76}),
        S('work',[H('Selected work',52),grid([card('journal-text','TS Corpus','Illustrative corpus research project.'),card('book','LexiTR','Illustrative lexical resource project.')],65,35)],{background:q.paper}),
        S('interests',[H('Research interests',44),C([card('people','Digital society','Explore language in social contexts.'),card('code-slash','Computational methods','Build transparent analytical workflows.')],{layout:'two',paddingY:0},{padding_x:0,mobile_layout:'stack'})],{background:q.light}),
        end('Let us collaborate.','Research visits, joint projects and interdisciplinary discussions.')
      ];
    }
    const originalLayouts=layouts.map(item=>item.slice());
    const themedLayouts=originalLayouts.map(([name,description,build],index)=>{
      const key=pagePalettes[index],palette=paletteLibrary[key];
      if(['Research Project','Academic Profile','Event & Workshop','Resources & Knowledge Hub'].includes(name))return [name,description,()=>completeSite(name,palette),key];
      if(name==='FriPeri — Full Landing'){
        return [name,description,()=>{
          const result=build();
          // FriPeri World belongs to these SECTION blocks, not global Design.
          const accents=[palette.deep,palette.paper,palette.light,palette.dark,
            palette.paper,palette.accent,palette.deep];
          result.forEach((block,i)=>{
            block.tone='custom';block.background=accents[i];
            block.foreground=[0,3,6].includes(i)?'#ffffff':palette.dark;
            block.width='wide';
            block.appearance={...block.appearance,
              surface:'full',height_mode:i===0?'viewport':'auto',
              svg_primary:palette.primary,svg_secondary:palette.accent,
              edge_color:i===6?palette.paper:(accents[i+1]||palette.paper)};
          });
          return result;
        },key];
      }
      return [name,description,()=>distinctPage(name,palette),key];
    });

    themedLayouts.unshift(
      ['Premium — Chromatic Triptych','Three flush full-height color panels and a project strip',()=>premiumPage('chromatic',paletteLibrary['electric-orchid']),'electric-orchid'],
      ['Premium — Color Editorial','Asymmetric color-block portfolio with stacked panels',()=>premiumPage('color-editorial',paletteLibrary['scholarly-grove']),'scholarly-grove'],
      ['Premium — FriPeri Product','Asymmetric product hero, feature composition and CTA',()=>premiumPage('product',paletteLibrary['friperi-world']),'friperi-world'],
      ['Premium — TS Corpus Research','Data-led research portal with metrics and analysis',()=>premiumPage('research',paletteLibrary['electric-orchid']),'electric-orchid'],
      ['Premium — LexiTR Resources','Editorial resource portal with asymmetric cards',()=>premiumPage('lexicon',paletteLibrary['tidal-ember']),'tidal-ember'],
      ['Premium — Academic Portfolio','Jane Doe profile with editorial typography and portrait composition',()=>premiumPage('portfolio',paletteLibrary['scholarly-grove']),'scholarly-grove'],
      ['FriPeri — One Page Landing','Six full-height product sections with statistics, charts, table and FAQ',()=>completeSite('FriPeri — One Page Landing',paletteLibrary['friperi-world']),'friperi-world'],
      ['Analytics Dashboard','KPI cards, three chart types and a project progress table',()=>completeSite('Analytics Dashboard',paletteLibrary['electric-orchid']),'electric-orchid']
    );
    const layoutCount=document.querySelector('.page-library-count');
    if(layoutCount)layoutCount.textContent=themedLayouts.length+' ready-to-edit layouts';

    // Derive miniature page previews from the same block factory as insertion.
    // No live content, external assets, editable controls or network requests.
    function miniaturePage(doc,palette){
      const preview=el('span','page-layout-miniature');
      preview.setAttribute('aria-hidden','true');
      preview.style.setProperty('--mini-paper',palette.paper);
      preview.style.setProperty('--mini-ink',palette.dark);
      preview.style.setProperty('--mini-accent',palette.primary);
      const browser=el('span','mini-browser');
      browser.append(el('span','mini-browser-dots','● ● ●'),el('span','mini-browser-address'));
      preview.append(browser);
      const viewport=el('span','mini-viewport');
      const header=el('span','mini-site-header');
      header.append(el('span','mini-brand','●'),el('span','mini-nav','Home   About   Contact'));
      viewport.append(header);
      function miniature(block,depth=0){
        const node=el('span','mini-block mini-'+block.type);
        const a=block.appearance||{};
        if(block.foreground)node.style.color=block.foreground;
        if(block.align)node.style.textAlign=block.align;
        if(block.type==='section'){
          node.dataset.layout=a.layout||'stack';
          if(a.layout==='custom')node.style.gridTemplateColumns=[a.grid_first||70,a.grid_second||30,...(a.grid_columns===3?[a.grid_third||30]:[])].map(v=>'minmax(0,'+v+'fr)').join(' ');
          if(block.background)node.style.background=block.background;
          else if(block.tone==='white')node.style.background='#ffffff';
          else if(block.tone==='soft')node.style.background=palette.light;
          if(a.svg_pattern&&a.svg_pattern!=='none'){
            node.classList.add('mini-art');
            node.style.setProperty('--mini-art',a.svg_primary||palette.primary);
          }
          if(a.edge==='wave')node.classList.add('mini-wave');
          if(a.height_mode==='viewport'||a.landing_style==='hero')node.classList.add('mini-hero');
          for(const child of block.children||[])node.append(miniature(child,depth+1));
        }else if(block.type==='heading'){
          node.classList.add('mini-'+(block.level||'h2'));
          node.textContent=block.text||'';
          if(block.accent){
            const accent=el('span','mini-heading-accent',block.accent);
            accent.style.color=a.accent_color||palette.highlight;
            node.append(accent);
          }
        }else if(block.type==='text'){
          const parsed=new DOMParser().parseFromString(block.html||'','text/html');
          node.textContent=parsed.body.textContent||'';
        }else if(block.type==='button'||block.type==='icon_button'){
          node.textContent=block.text||'Explore more';
          node.style.background=a.variant==='outline'?'transparent':a.button_background||palette.primary;
          node.style.color=a.variant==='outline'?(block.foreground||'inherit'):a.button_text||'#ffffff';
          if(a.variant==='outline')node.style.border='1px solid currentColor';
        }else if(block.type==='callout'){
          node.style.background=a.background_color||palette.light;node.style.color=a.body_color||palette.dark;node.style.borderRadius='4px';node.style.padding='5px';node.append(el('span','mini-text-line',block.card_icon?'◆':''),el('strong','mini-heading',block.title||''),el('small','mini-text',block.text||''));
        }else if(block.type==='brand_logo'){
          node.append(el('span','mini-logo-mark','F'),el('span','mini-logo-title','FriPeri'));
        }else if(block.type==='image'||block.type==='video'){
          node.append(el('span','mini-image-mark','▧'));
        }else if(block.type==='team'){
          for(const member of (block.items||[]).slice(0,3)){
            const tile=el('span','mini-person');tile.append(el('span','mini-person-photo','●'),el('span','',member.name||'Team member'),el('small','',member.title||''));node.append(tile);
          }
        }else if(block.type==='stats'){
          for(const stat of (block.items||[]).slice(0,4)){
            const tile=el('span','mini-stat');tile.append(el('b','',stat.value),el('small','',stat.label));node.append(tile);
          }
        }else if(block.type==='chart'){
          node.dataset.chartType=block.chart_type;
          const plot=el('span','mini-chart-plot');
          if(block.chart_type==='pie'){
            let at=0;const total=block.chart_data.reduce((s,r)=>s+Math.max(0,r.value),0);
            const stops=block.chart_data.map(r=>{const start=at;at+=total?Math.max(0,r.value)/total*100:0;return r.color+' '+start+'% '+at+'%';});
            plot.style.background='conic-gradient('+stops.join(',')+')';
          }else{
            const max=Math.max(1,...block.chart_data.map(r=>r.value));
            block.chart_data.forEach(r=>{const mark=el('span','mini-chart-mark');mark.style.background=r.color;mark.style.setProperty('--mini-value',Math.max(0,r.value)/max*100+'%');plot.append(mark);});
          }
          node.append(plot);
        }else if(block.type==='table'){
          for(const row of (block.rows||[]).slice(0,4)){const line=el('span','mini-table-row');row.forEach(v=>line.append(el('span','',v)));node.append(line);}
        }else if(block.type==='faq'){
          for(const item of (block.items||[]).slice(0,3))node.append(el('span','mini-faq-row',(item.question||'Question')+'  +'));
        }else{
          for(const item of (block.items||[]).slice(0,4))node.append(el('span','mini-text-line',typeof item==='string'?item:item.label||item.name||item.value||''));
        }
        return node;
      }
      // Show all sections as a compact overview, clipping naturally at the frame.
      for(const block of doc)viewport.append(miniature(block));
      preview.append(viewport);
      return preview;
    }

    themedLayouts.forEach(([name,description,build,paletteId],i)=>{
      const item=button('',()=>{},'page-layout-tile');
      item.dataset.layoutIndex=String(i);
      const sketch=el('span','page-layout-sketch sketch-'+i);
      const palette=paletteLibrary[paletteId];
      item.dataset.palette=paletteId;
      sketch.className='page-layout-preview';
      sketch.append(miniaturePage(build(),palette));
      item.append(sketch,el('strong','',name),el('small','',description));
      const paletteTag=el('span','page-layout-palette',palette.name);
      item.append(paletteTag);
      item.addEventListener('click',()=>{
        if(blocks().length && !window.confirm('Replace the current page blocks with '+name+'? You can undo this change.'))return;
        const next=build();
        if(blockCount(next)>80)return message(t('limit'),true);
        mutate(()=>{blocks().splice(0,blocks().length,...next);selected=-1;});
        document.getElementById('page-layout-notice').textContent=name+' ('+palette.name+') is ready. All colors belong to page sections; your global Design settings were not changed. Edit blocks below or select Preview.';
        document.querySelector('.builder-workspace')?.scrollIntoView({block:'start',behavior:'smooth'});
      });
      gallery.append(item);
    });
  }
  document.getElementById('builder-starter')?.addEventListener('click',()=>{
    if(blockCount(blocks())>77)return message(t('limit'),true);
    mutate(()=>{blocks().push({...newBlock('heading'),text:t('starter_title'),level:'h1',tone:'soft',align:'center',width:'wide'},{...newBlock('text'),html:el('p','',t('starter_text')).outerHTML,align:'center'},{...newBlock('button'),text:t('starter_button'),url:'/contact',align:'center'});});
  });
  function formData() { const data=new FormData();data.set('editor_token',config.token);data.set('content_language_code',config.languageCode);data.set('homepage_mode','custom');return data; }
  saveDraftButton?.addEventListener('click', () => {
    forcedPostStatus = 'draft';
    saveButton.click();
  });
  saveButton.addEventListener('click',async()=>{
    const requestedAction = forcedPostStatus || 'publish';
    forcedPostStatus = null;
    if(busy) return;
    if (page === 'post' && details) {
      const statusField = details.querySelector('[name="status"]');
      if (statusField) {
        statusField.value = requestedAction === 'draft' ? 'draft' : 'published';
        statusField.dispatchEvent(new Event('change', {bubbles: true}));
      }
      forcedPostStatus = null;
    }
    if(details && !details.checkValidity()) {
      const invalid = details.querySelector(':invalid');
      const panel = invalid?.closest('[data-builder-language-fields]');
      if(panel) { const picker=document.getElementById('builder-language');picker.value=panel.dataset.builderLanguageFields;picker.dispatchEvent(new Event('change')); }
      details.reportValidity(); return;
    }
    checkpoint();const data=formData(),sent=snapshot(),sentMetadata=metadata();
    if(details) new FormData(details).forEach((value,key)=>data.set(key,value));
    if(page === 'page') data.set('save_action',requestedAction);
    Object.entries(documents).forEach(([suffix,doc])=>data.set(contentPrefix+suffix,JSON.stringify(doc)));
    busy++;updateStatus();message(t('saving'));
    try {const response=await fetch(endpoint,{method:'POST',body:data});const result=await responseJSON(response);if(!response.ok)throw new Error(result.error||t('error'));saved=sent;savedMetadata=sentMetadata;message(result.message);
      if(page === 'post' && result.endpoint){
        endpoint=result.endpoint;details.action=endpoint;historyReplace(endpoint);
        if(metadata() === sentMetadata) {
          document.dispatchEvent(new CustomEvent('content:image-saved', {detail:result.image_path}));
          savedMetadata=metadata();
        }
      }
      if(result.url && page === 'page'){const link=document.getElementById('page-public-link');link.href=result.url;link.hidden=false;if(saveDraftButton)saveDraftButton.hidden=true;}if(page === 'home') document.dispatchEvent(new CustomEvent('homepage:saved', {detail:'custom'}));}
    catch(error){message(error.message||t('error'),true);}finally{busy--;updateStatus();}
  });
  const dialog=document.getElementById('builder-preview-dialog'),frame=document.getElementById('builder-preview-frame');
  previewButton.addEventListener('click',async()=>{
    const data=formData();if(page==='post' && details)new FormData(details).forEach((value,key)=>{if(!(value instanceof File))data.set(key,value);});data.set('document',JSON.stringify(blocks()));busy++;updateStatus();
    const code=config.languages.find(item=>item.suffix===language).code;
    try {const response=await fetch(endpoint+'/preview?lang='+encodeURIComponent(code),{method:'POST',body:data});if(!response.ok){const result=await responseJSON(response);throw new Error(result.error||t('error'));}frame.srcdoc=await response.text();dialog.showModal();}
    catch(error){message(error.message||t('error'),true);}finally{busy--;updateStatus();}
  });
  document.querySelectorAll('[data-preview-width]').forEach(node=>node.addEventListener('click',()=>{frame.classList.toggle('is-mobile',node.dataset.previewWidth==='mobile');}));
  document.getElementById('builder-close-preview').addEventListener('click',()=>dialog.close());
  details?.addEventListener('input',updateStatus);
  details?.addEventListener('change',updateStatus);
  details?.addEventListener('submit',event=>{event.preventDefault();saveButton.click();});
  window.addEventListener('beforeunload',event=>{if(snapshot()!==saved || metadata()!==savedMetadata || busy){event.preventDefault();event.returnValue='';}});
  render();
})();
