import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const size=144, fps=32;
const words=(...values)=>{
  const buffer=Buffer.alloc(values.length*4);
  values.forEach((v,i)=>buffer.writeUInt32LE(v,i*4));
  return buffer;
};
const chunk=(tag,...parts)=>{
  const data=Buffer.concat(parts);
  return Buffer.concat([Buffer.from(tag),words(data.length),data]);
};

// SysAnimate32 accepts silent, uncompressed DIB streams. Keeping all frames
// DWORD-aligned lets the installer play them without a codec or JS runtime.
function avi(frames){
  const count=frames.length,bytes=frames[0].length;
  const main=chunk('avih',words(1e6/fps,bytes*fps,0,16,count,0,1,bytes,size,size,0,0,0,0));
  const video=chunk('strh',Buffer.from('vidsDIB '),words(0,0,0,1,fps,0,count,bytes,0xffffffff,0,0,size|(size<<16)));
  const dib=chunk('strf',words(40,size,size,1|(24<<16),0,bytes,0,0,0,0));
  const header=chunk('LIST',Buffer.from('hdrl'),main,chunk('LIST',Buffer.from('strl'),video,dib));
  const data=chunk('LIST',Buffer.from('movi'),...frames.map(frame=>chunk('00db',frame)));
  const index=chunk('idx1',...frames.map((_,i)=>Buffer.concat([Buffer.from('00db'),words(16,4+i*(bytes+8),bytes)])));
  return chunk('RIFF',Buffer.from('AVI '),header,data,index);
}

function orbit(t){
  const angle=t*360,breath=Math.sin(t*2*Math.PI);
  return `
    <defs>
      <linearGradient id="arc" x1="0" x2=".85" y2="1">
        <stop stop-color="#55dcff"/><stop offset=".45" stop-color="#007aff"/><stop offset="1" stop-color="#8462fc"/>
      </linearGradient>
      <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>
    </defs>
    <g fill="none" stroke-linecap="round" transform="rotate(${angle} 72 72)">
      <circle cx="72" cy="72" r="46" stroke="#e5efff" stroke-width="6"/>
      <g stroke="url(#arc)" stroke-dasharray="198 100">
        <circle cx="72" cy="72" r="46" stroke-width="13" opacity=".32" filter="url(#glow)"/>
        <circle cx="72" cy="72" r="46" stroke-width="7"/>
      </g>
      <circle cx="72" cy="72" r="${34+2*breath}" stroke="url(#arc)" stroke-width="3" opacity=".68"
              stroke-dasharray="100 150" transform="rotate(${-3*angle} 72 72)"/>
      <circle cx="54" cy="29.65" r="3.5" fill="#fff" opacity=".8"/>
    </g>`;
}

function complete(t){
  const stroke=Math.max(0,Math.min(1,(t-.18)*1.65));
  return `
    <g transform="translate(72 72) scale(${1-.16*Math.exp(-6*t)*Math.cos(9*t)})">
      <circle r="57" fill="#edfaf3"/>
      <circle r="46" stroke="#28b76a" stroke-width="6" fill="#fff"/>
      <path d="M-20 0 L-6 14 L21 -15" stroke="#21aa61" fill="none" stroke-width="7"
            stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${62*stroke} 80"/>
    </g>`;
}

export async function buildMotion(dir){
  for(const [name,draw,count] of [['orbit',orbit,48],['complete',complete,20]]){
    const frames=[];
    for(let i=0;i<count;i++){
      const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${draw(i/count)}</svg>`;
      const rgb=await sharp(Buffer.from(svg),{density:144}).resize(size,size).flatten({background:'#fff'}).removeAlpha().flip().raw().toBuffer();
      for(let j=0;j<rgb.length;j+=3){
        const red=rgb[j];rgb[j]=rgb[j+2];rgb[j+2]=red;
      }
      frames.push(rgb);
    }
    fs.writeFileSync(path.join(dir,name+'.avi'),avi(frames));
  }
}
