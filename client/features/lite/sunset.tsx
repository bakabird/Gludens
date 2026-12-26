// Original pixel landscape for an idle viewport. All contours use the same pixel grid.
function landscape() {
  let seed = 193;
  const rand = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  const int = (max: number) => Math.floor(rand() * max);
  const pixels: {fill: string; d: string}[] = [];
  function rect(x: number, y: number, w: number, h: number, color: string) {
    const d = `M${x} ${y}h${w}v${h}h-${w}z`;
    const last = pixels.at(-1);
    if (last?.fill === color) last.d += d;
    else pixels.push({ fill: color, d });
  }
  for (let i = 0; i < 110; i++) {
    const x = int(256), y = int(62);
    rect(x, y, 1, 1, ["#8d83a4", "#ffc895", "#695f87"][int(3)]!);
    if (i % 19 === 0) {
      rect(x-1,y,3,1,"#ecc6ad");
      rect(x,y-1,1,3,"#ecc6ad");
    }
  }
  for (let y = -17; y <= 17; y++) {
    const w = Math.round(Math.sqrt(305-y*y));
    rect(149-w, 69+y, 2*w, 1, y < 0 ? "#fff4b4" : "#ffde86");
  }
  for (const [x,y,w] of [[20,51,52],[72,38,33],[188,47,41],[105,64,22],[226,60,30],[22,69,75],[164,74,36]]) {
    for (let i = 0; i < w; i++) {
      const h = 1+Math.floor(Math.sin(i/w*Math.PI)*(2+2*Math.sin(i/4)+rand()*2));
      rect(x+i, y-h, 1, h, y<55?"#a26783":"#ff9978");
    }
    rect(x-5,y,w+8,1,"#ffbe88");
    rect(x+int(w),y+2,10,1,"#ffb685");
  }
  function pine(x:number,y:number,h:number,c:string) {
    rect(x,y-h,1,h,c);
    for(let t=2;t<h*0.9;t++) {
      const w = Math.max(1,Math.floor(t*0.22*(0.5+rand()*0.7)));
      rect(x-w,y-h+t,w*2+1,1,c);
      rect(x-w,y-h+t+1,1,1,c);
    }
  }
  function ridge(path:number[],color:string,trees=0) {
    for(let x=0;x<256;x++) {
      const f = x*(path.length-1)/256;
      const i = Math.floor(f);
      const y = Math.floor(path[i]+(f-i)*(path[i+1]-path[i])+Math.sin(x/3)*0.9+rand()*2);
      rect(x,y,1,145-y,color);
      if (trees && rand()<0.5) pine(x,y+1,2+int(trees),color);
    }
  }
  ridge([66,72,59,69,81,76,84,90,77,73,58,67,56],"#955873");
  ridge([55,67,78,72,87,82,90,96,91,86,75,84,68],"#603f68");
  ridge([71,79,84,91,93,98,100,95,86,81,72],"#3b3256",5);
  rect(0,99,256,46,"url(#lite-water)");
  for(let i=0;i<300;i++){
    const y=int(43), x=int(256);
    rect(x,99+y,1+int(10),1,Math.abs(x-147)<6+int(22)?["#ffb577","#ff9164","#ffdd91"][int(3)]!:"#865375");
  }
  ridge([70,93,100,105,110,122,135,142,138,128,116,110,104,93,81],"#262542",10);
  ridge([87,98,111,113,130,142,143,131,128,117,94],"#161830",7);
  for(const [x,h] of [[1,109],[12,85],[24,59],[39,48],[51,32],[226,50],[208,40],[239,80],[253,95]]) pine(x,125,h,"#111329");
  ridge([112,117,121,124,123,128,133,137,140,136,129,122,121,114],"#0e1022");
  for(let i=0;i<76;i++){
    const x=int(256);
    rect(x,Math.floor(118+Math.sin(x/256*Math.PI)*17)+int(10),int(3)+1,1,["#2c253c","#633750","#f88046"][int(3)]!);
  }
  // A tiny camper, scarf and antenna, looking across the lake.
  const sprite=[
    "     o           ",
    "     x           ",
    "     x           ",
    "  bbbbbbbbbbb    ",
    " bgggggggggwwb   ",
    "bgggggbbbbbbwwb  ",
    "bggggbxxxxxxbwb  ",
    "bxgggbxcxxcxbwb  ",
    "bxgggbxcxxcxbwb  ",
    "bggggbxxxxxxbwb  ",
    " bggggbbbbbbwb   ",
    "  bbbbbbbbbbb    ",
    "  rrooooooooo    ",
    "rrrobbgggggb     ",
    "  bdgbggggggb    ",
    "  bdgbggggggb    ",
    "  bbbxxbbxxbb    ",
    "     bb  bbb     ",
  ];
  const colors:Record<string,string>={x:"#191629",b:"#35243c",g:"#c89c98",w:"#ffe4ad",o:"#ff8b39",r:"#ec4a29",c:"#ffe598",d:"#775166"};
  sprite.forEach((row,y)=>[...row].forEach((c,x)=>{if(c!==" ")rect(60+x,108+y,1,1,colors[c]);}));
  return pixels.map((path, i) => <path key={i} {...path}/>);
}
const scenery = landscape();

export function Sunset() {
  return <svg viewBox="0 0 256 144" preserveAspectRatio="xMidYMid slice" shapeRendering="crispEdges" aria-hidden="true" className="lite-sunset">
    <defs>
      <linearGradient id="lite-sky" x2="0" y2="1">
        <stop stopColor="#1d1b41"/><stop offset=".22" stopColor="#4d3c73"/>
        <stop offset=".43" stopColor="#dc6a73"/><stop offset=".6" stopColor="#ffac68"/>
      </linearGradient>
      <linearGradient id="lite-water" x2="0" y2="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(0 99) scale(1 42)">
        <stop stopColor="#ed8570"/><stop offset="1" stopColor="#543761"/>
      </linearGradient>
    </defs>
    <path fill="url(#lite-sky)" d="M0 0h256v144H0z"/>
    {scenery}
  </svg>;
}
