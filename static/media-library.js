"use strict";
document.addEventListener("DOMContentLoaded", () => {
  const root=document.querySelector(".media-library");
  if(!root)return;
  const preview=root.querySelector("#media-preview"), img=root.querySelector("#media-preview-image");
  const set=(id,value)=>{root.querySelector("#"+id).textContent=value;};
  const grid=root.querySelector("#media-grid");
  const viewButtons=[...root.querySelectorAll("[data-media-view]")];
  function view(mode){grid.classList.toggle("is-list",mode==="list");viewButtons.forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.mediaView===mode)));try{localStorage.setItem("friperi-media-view",mode);}catch(_){}}
  let initial="grid";try{initial=localStorage.getItem("friperi-media-view")||"grid";}catch(_){}view(initial);
  viewButtons.forEach(b=>b.addEventListener("click",()=>view(b.dataset.mediaView)));
  let trigger;
  const metaForm=root.querySelector("#media-metadata-form");
  const metaKeys=["title","description","tags","alt_text"];
  root.querySelectorAll("[data-preview-url]").forEach(b=>b.addEventListener("click",()=>{
    trigger=b;const d=b.dataset;
    metaForm.elements.filename.value=d.previewName;
    for(const key of metaKeys)metaForm.elements[key].value=d["preview"+(key==="alt_text"?"AltText":key[0].toUpperCase()+key.slice(1))]||"";
    set("media-metadata-status","");set("media-detail-status","");
    set("media-detail-name",d.previewName);set("media-detail-size",d.previewSize);set("media-detail-format",d.previewFormat);set("media-detail-dimensions","Loading…");
    set("media-detail-duplicates",d.previewDuplicates?d.previewDuplicates+" identical files in this group":"Not scanned / no match");
    root.querySelector("#media-detail-url").value=new URL(d.previewUrl,location.origin).href;
    root.querySelector("#media-download").href=d.previewUrl;root.querySelector("#media-download").download=d.previewName;
    img.alt=d.previewName;img.src=d.previewUrl;preview.showModal();
  }));
  metaForm.addEventListener("submit",async e=>{
    e.preventDefault();const btn=metaForm.querySelector("button[type=submit]");btn.disabled=true;
    try{
      const response=await fetch(metaForm.action,{method:"POST",body:new FormData(metaForm),credentials:"same-origin"});
      if(!response.ok)throw Error("Could not save metadata.");
      const {metadata}=await response.json();
      if(trigger){
        for(const key of metaKeys)trigger.dataset["preview"+(key==="alt_text"?"AltText":key[0].toUpperCase()+key.slice(1))]=metadata[key];
        const name=trigger.closest(".media-card").querySelector(".media-name");name.textContent=metadata.title||trigger.dataset.previewName;name.title=name.textContent;
      }
      set("media-metadata-status","Metadata saved.");
    }catch(e){set("media-metadata-status",e.message);}finally{btn.disabled=false;}
  });
  img.addEventListener("load",()=>set("media-detail-dimensions",img.naturalWidth+" × "+img.naturalHeight+" px"));
  img.addEventListener("error",()=>set("media-detail-dimensions","Preview unavailable"));
  root.querySelectorAll(".media-thumb img").forEach(i=>{const broken=()=>i.closest(".media-thumb").classList.add("is-broken");i.addEventListener("error",broken);if(i.complete&&!i.naturalWidth)broken();});
  preview.addEventListener("close",()=>{img.removeAttribute("src");trigger?.focus();});
  root.querySelectorAll("[data-close-dialog]").forEach(b=>b.addEventListener("click",()=>b.closest("dialog").close()));
  root.querySelectorAll("[data-copy-url]").forEach(b=>b.addEventListener("click",async()=>{
    const url=b.dataset.copyUrl||root.querySelector("#media-detail-url").value;
    try{await navigator.clipboard.writeText(new URL(url,location.origin).href);b.title="Copied";b.setAttribute("aria-label","Copied");const status=root.querySelector("#media-status");status.textContent="Image URL copied.";if(preview.open)root.querySelector("#media-detail-status").textContent="Copied.";}
    catch(_){if(!preview.open){b.closest(".media-card")?.querySelector("[data-preview-url]")?.click();}const input=root.querySelector("#media-detail-url");input.focus();input.select();}
  }));
  const upload=root.querySelector("#media-upload"),form=root.querySelector("#media-upload-form"),input=root.querySelector("#media-files"),drop=root.querySelector("#media-dropzone"),list=root.querySelector("#media-upload-list"),submit=form.querySelector("button[type=submit]");let files=[];
  root.querySelector("#media-open-upload").addEventListener("click",()=>upload.showModal());
  const uploadFields=root.querySelector("#media-upload-fields");
  function select(items){
    files=[...items];uploadFields.replaceChildren();list.textContent="";
    files.forEach((file,index)=>{
      const group=document.createElement("fieldset");group.className="media-upload-metadata";
      const legend=document.createElement("legend");legend.textContent=file.name;group.append(legend);
      for(const [key,label,max] of [["title","Title",160],["description","Description",2000],["tags","Tags",500],["alt_text","Alt text",300]]){
        const wrapper=document.createElement("label");wrapper.textContent=label;
        const field=document.createElement(key==="description"?"textarea":"input");field.maxLength=max;field.dataset.key=key;
        if(key==="title")field.value=file.name.replace(/\.[^.]+$/,"").replace(/[-_]+/g," ").slice(0,max);
        if(key==="description")field.rows=2;
        wrapper.append(field);group.append(wrapper);
      }
      uploadFields.append(group);
    });submit.disabled=!files.length;
  }
  input.addEventListener("change",()=>select(input.files));
  drop.addEventListener("dragover",e=>{e.preventDefault();drop.classList.add("is-dragover");});
  drop.addEventListener("dragleave",()=>drop.classList.remove("is-dragover"));
  drop.addEventListener("drop",e=>{e.preventDefault();drop.classList.remove("is-dragover");select(e.dataTransfer.files);});
  form.addEventListener("submit",async e=>{
    e.preventDefault();if(!files.length)return;
    submit.disabled=true;input.disabled=true;const failures=[];let successes=0;
    for(const [i,file] of files.entries()){
      list.textContent="Uploading "+(i+1)+" of "+files.length+" — "+file.name;
      if(file.size>25*1024*1024||!["image/png","image/jpeg","image/webp"].includes(file.type)){failures.push(file.name+": unsupported format or size");continue;}
      const data=new FormData();data.append("settings_token",form.elements.settings_token.value);data.append("file",file);
      uploadFields.children[i].querySelectorAll("[data-key]").forEach(field=>data.append(field.dataset.key,field.value));
      try{const response=await fetch(form.action,{method:"POST",body:data,credentials:"same-origin"});const url=new URL(response.url);if(response.ok&&url.pathname==="/admin/media"&&url.searchParams.get("saved")==="1")successes++;else failures.push(file.name+": "+(url.searchParams.get("error")||"upload failed"));}
      catch(_){failures.push(file.name+": network error");}
    }
    files=[];input.value="";input.disabled=false;uploadFields.replaceChildren();
    if(!failures.length){location.assign("/admin/media?saved=1");return;}
    list.textContent=successes+" uploaded; "+failures.length+" failed.\n"+failures.join("\n");
  });
  root.querySelectorAll("dialog").forEach(d=>d.addEventListener("click",e=>{if(e.target!==d)return;const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}));
});
