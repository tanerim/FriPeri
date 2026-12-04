/* Shared chart renderer for the builder, preview and published pages. */
(() => {
  const NS='http://www.w3.org/2000/svg';
  const make=(tag,attrs={},text)=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));if(text!==undefined)n.textContent=text;return n;};
  function render(host,block){
    host.replaceChildren();
    const rows=block.chart_data||[],type=block.chart_type||'column';
    const title=document.createElement('h3');title.textContent=block.title||'';if(block.title)host.append(title);
    const W=720,H=type==='bar'?Math.max(240,rows.length*34+80):360;
    const svg=make('svg',{viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':block.title||'Chart'});
    host.append(svg);
    const label=(x,y,text,anchor='middle',size=12)=>svg.append(make('text',{x,y,'text-anchor':anchor,'font-size':size,fill:'currentColor'},text));
    const line=(x1,y1,x2,y2)=>svg.append(make('line',{x1,y1,x2,y2,stroke:'currentColor','stroke-opacity':.18}));
    const shape=(tag,attrs,row)=>{const n=make(tag,{...attrs,fill:row.color});n.append(make('title',{},row.label+': '+row.value));svg.append(n);};
    if(type==='pie'){
      const total=rows.reduce((s,r)=>s+Math.max(0,r.value),0);let angle=-Math.PI/2;
      if(!total)label(W/2,H/2,'No positive values');
      for(const row of rows){if(row.value<=0||!total)continue;const delta=row.value/total*Math.PI*2,next=angle+delta,r=132,cx=W/2,cy=H/2;
        if(delta>=Math.PI*2-1e-9)shape('circle',{cx,cy,r},row);
        else shape('path',{d:`M ${cx} ${cy} L ${cx+r*Math.cos(angle)} ${cy+r*Math.sin(angle)} A ${r} ${r} 0 ${delta>Math.PI?1:0} 1 ${cx+r*Math.cos(next)} ${cy+r*Math.sin(next)} Z`},row);
        if(block.show_values!==false&&delta>.25)label(cx+158*Math.cos(angle+delta/2),cy+158*Math.sin(angle+delta/2)+4,row.value);
        angle=next;
      }
    }else{
      const min=Math.min(0,...rows.map(r=>r.value)),max=Math.max(0,...rows.map(r=>r.value)),span=max-min||1;
      const left=type==='bar'?150:76,right= W-32,top=22,bottom=H-64,pw=right-left,ph=bottom-top;
      const x=v=>left+(v-min)/span*pw,y=v=>bottom-(v-min)/span*ph;
      for(let i=0;i<=4;i++){const v=min+span*i/4;if(type==='bar'){line(x(v),top,x(v),bottom);label(x(v),bottom+18,Number(v.toPrecision(5)));}else{line(left,y(v),right,y(v));label(left-8,y(v)+4,Number(v.toPrecision(5)),'end');}}
      rows.forEach((row,i)=>{
        if(type==='bar'){const step=ph/Math.max(1,rows.length), yy=top+i*step+step*.19;shape('rect',{x:Math.min(x(0),x(row.value)),y:yy,width:Math.abs(x(row.value)-x(0)),height:step*.62,rx:2},row);label(left-8,yy+step*.31+4,row.label.slice(0,19),'end');if(block.show_values!==false)label(x(row.value)+(row.value>=0?5:-5),yy+step*.31+4,row.value,row.value>=0?'start':'end');}
        else{const step=pw/Math.max(1,rows.length),xx=left+i*step+step*.2;shape('rect',{x:xx,y:Math.min(y(0),y(row.value)),width:step*.6,height:Math.abs(y(row.value)-y(0)),rx:2},row);label(xx+step*.3,bottom+18,row.label.slice(0,Math.max(3,Math.floor(step/7))));if(block.show_values!==false)label(xx+step*.3,y(row.value)+(row.value>=0?-5:13),row.value);}
      });
      if(block.x_label)label((left+right)/2,H-12,block.x_label);
      if(block.y_label){const n=make('text',{x:15,y:(top+bottom)/2,transform:`rotate(-90 15 ${(top+bottom)/2})`,'text-anchor':'middle',fill:'currentColor','font-size':12},block.y_label);svg.append(n);}
    }
    if(block.legend!==false){const legend=document.createElement('ul');legend.className='friperi-chart-legend';rows.forEach(row=>{const li=document.createElement('li'),swatch=document.createElement('span');swatch.style.backgroundColor=row.color;li.append(swatch,document.createTextNode(row.label+' · '+row.value));legend.append(li);});host.append(legend);}
  }
  window.FriPeriChart={render};
  function init(){document.querySelectorAll('[data-friperi-chart]').forEach(host=>{try{render(host,JSON.parse(host.dataset.friperiChart));}catch(e){/* Keep server-rendered data table on failure. */}});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
