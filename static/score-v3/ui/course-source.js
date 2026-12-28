import {inspectImport} from "../adapters/import-inspection.js";
import {checkMigration} from "../adapters/project-package.js";

const positiveInteger=value=>Number.isSafeInteger(value)&&value>0;

export function readCourseSources(document,assets){
  const report=checkMigration(document,assets);
  if(!report)return null;
  const metadata=inspectImport(assets.get(report.sourceAsset)).data?.captureSources;
  if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))return null;
  const lessonId=positiveInteger(metadata.lessonId)?metadata.lessonId:null;
  const byMeasure=new Map();
  for(const {id,number} of report.measures??[]){
    if(!positiveInteger(number)||typeof id!=="string")continue;
    const source=metadata.measureMap?.[number];
    if(!source||typeof source!=="object")continue;
    const time=Number.isFinite(source.videoTime)&&source.videoTime>=0&&
      source.videoTime<=Number.MAX_SAFE_INTEGER/1000?source.videoTime:null;
    byMeasure.set(id,{
      originalMeasure:positiveInteger(source.originalMeasure)?source.originalMeasure:null,
      time,
      image:lessonId&&typeof source.imageHash==="string"&&/^[0-9a-f]{64}$/.test(source.imageHash)
        ?"/course-score/"+lessonId+"/image/"+source.imageHash+".png":null,
      video:lessonId&&time!==null?"/video/"+lessonId:null
    });
  }
  return {lessonId,byMeasure};
}

function clock(time){
  const milliseconds=Math.round(time*1000);
  const seconds=Math.floor(milliseconds/1000);
  const pad=n=>String(n).padStart(2,"0");
  const minutes=Math.floor(seconds/60);
  const fraction=String(milliseconds%1000).padStart(3,"0").replace(/0+$/,"");
  return minutes+":"+pad(seconds%60)+(fraction?"."+fraction:"");
}

export function createCourseSourcePanel(root){
  const info=root.querySelector("#course-source-info");
  const imageStatus=root.querySelector("#course-image-status");
  const imageLink=root.querySelector("#course-image-link");
  const videoStatus=root.querySelector("#course-video-status");
  const jump=root.querySelector("#course-video-jump");
  const player=root.querySelector("#course-video");
  let active=null,lookup=null;

  function stopVideo(){
    player.onloadedmetadata=player.onseeked=player.onerror=null;
    if(player.hasAttribute("src")){player.pause();player.removeAttribute("src");player.load();}
    player.hidden=true;
  }
  function show(course,measureId){
    const source=course?.byMeasure.get(measureId);
    if(active?.course===course&&active?.source===source)return;
    const view={course,source};active=view;
    lookup?.abort();lookup=null;
    stopVideo();jump.hidden=true;jump.onclick=null;
    imageLink.hidden=true;imageLink.removeAttribute("href");imageLink.replaceChildren();
    root.hidden=!course;
    if(!course)return;
    if(!source){
      info.textContent="本小节没有课程来源记录。";
      imageStatus.textContent=videoStatus.textContent="";
      return;
    }
    info.textContent=[
      course.lessonId?"第 "+String(course.lessonId).padStart(3,"0")+" 课":null,
      source.originalMeasure?"片段原第 "+source.originalMeasure+" 小节":null,
      source.time!==null?"视频 "+clock(source.time):"未记录视频时间"
    ].filter(Boolean).join(" · ");
    imageStatus.textContent=source.image?"正在读取对应截图…":"缺少截图来源。";
    if(source.image){
      const image=new Image();
      image.alt="当前小节的课程截图";
      image.onload=()=>{
        if(active!==view)return;
        imageLink.href=source.image;imageLink.append(image);imageLink.hidden=false;
        imageStatus.textContent="点击截图可查看原尺寸。";
      };
      image.onerror=()=>{if(active===view)imageStatus.textContent="找不到对应截图。";};
      image.src=source.image;
    }
    videoStatus.textContent=source.video?"正在检查课程视频…":"缺少可跳转的视频来源。";
    if(!source.video)return;
    lookup=new AbortController();
    // A single byte is enough to check the existing video route.
    fetch(source.video,{headers:{Range:"bytes=0-0"},signal:lookup.signal}).then(response=>{
      response.body?.cancel().catch(()=>{});
      if(active!==view)return;
      if(!response.ok||!response.headers.get("Content-Type")?.startsWith("video/"))
        throw Error("Video unavailable");
      videoStatus.textContent="";
      jump.hidden=false;
    }).catch(()=>{
      if(active===view)videoStatus.textContent="找不到对应课程视频。";
    });
    jump.onclick=()=>{
      stopVideo();
      videoStatus.textContent="正在打开课程视频…";
      const unavailable=message=>{stopVideo();videoStatus.textContent=message;};
      player.onerror=()=>unavailable("无法打开对应课程视频。");
      const located=()=>{videoStatus.textContent="已定位到 "+clock(source.time)+"。";};
      player.onloadedmetadata=()=>{
        if(!Number.isFinite(player.duration)||source.time>=player.duration){
          unavailable("视频没有记录中的时间点。");
          return;
        }
        player.hidden=false;
        if(player.currentTime===source.time){located();return;}
        videoStatus.textContent="正在定位到 "+clock(source.time)+"…";
        player.onseeked=()=>{player.onseeked=null;located();};
        player.currentTime=source.time;
      };
      player.src=source.video;
      player.load();
    };
  }
  return {show};
}
