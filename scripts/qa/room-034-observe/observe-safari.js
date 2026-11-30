(async function exerciseRoom() {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (label, test, seconds = 27) => {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
      const result = test();
      if (result) return result;
      await wait(140);
    }
    throw Error('Timed out waiting for '+label);
  };
  const button = (label, prefix = false) => until(label, () =>
    Array.from(document.querySelectorAll('button')).find(el => !el.disabled &&
      (prefix ? el.textContent.trim().startsWith(label) : el.textContent.trim() === label)));
  const report = async (step, data = {}) => {
    const r = await fetch('/qa-safe-observation', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({step, ...data})});
    if (!r.ok) throw Error('Local observer failed');
  };
  try {
    await report('open', {ua:navigator.userAgent});
    const v = await until('first decoded frame', () => {
      const el = document.querySelector('video');
      return el && el.readyState >= 2 && el.videoWidth >= 300 && !el.paused && el;
    },65);
    const canvas = document.createElement('canvas');canvas.width=1;canvas.height=1;
    const c=canvas.getContext('2d');c.drawImage(v, 0, 0, 1, 1);const [r,g,b] = c.getImageData(0,0,1,1).data;
    if(r < 120 || r < g*1.6 || r < b*1.6) throw Error('QA picture had unexpected colour');
    await report('video', {width:v.videoWidth,height:v.videoHeight});
    (await button('Pantalla completa')).click();
    const exit = await button('Salir de pantalla completa');
    await until('fullscreen dimensions',()=> {
      const rect=document.querySelector('.room-layout')?.getBoundingClientRect();
      return rect&&Math.abs(rect.top)<4&&rect.width>=innerWidth*.96&&rect.height>=innerHeight*.9;
    });
    await wait(500);exit.click();await button('Pantalla completa');
    (await button('Chat de la sesión',true)).click();
    const entry = await until('message box',()=>document.querySelector('[aria-label="Mensaje"]')||[...document.querySelectorAll('input,textarea')].find(el=>el.labels&&Array.from(el.labels).some(l=>l.textContent.trim()==='Mensaje')));
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(entry),'value').set;
    setter.call(entry,'Hola desde Safari QA');entry.dispatchEvent(new Event('input',{bubbles:true}));
    (await button('Enviar')).click();
    await until('message reply from other peer',()=>document.querySelector('[role=log]')?.textContent.includes('Recibido en el Mac QA'));
    await report('chat');
    (await button('Solicitar control')).click();await button('Terminar control');
    (await button('Pantalla completa')).click();await button('Salir de pantalla completa');await wait(300);
    const rect=v.getBoundingClientRect();
    for(const ev of ['pointerdown','pointerup']) {
      v.dispatchEvent(new PointerEvent(ev,{isPrimary:true,pointerType:'mouse',pointerId:211,button:0,
        clientX:rect.left+rect.width*.5,clientY:rect.top+rect.height*.5,
        bubbles:true,cancelable:true}));
    }
    (await button('Herramientas y chat')).click();(await button('Teclado')).click();
    const key = await until('remote input',()=>document.getElementById('remote-key-input'));
    key.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'ñ',bubbles:true}));
    await report('host-checked');
  } catch(e) { await report('failed',{reason:String(e.message).slice(0,150)}); }
})();
