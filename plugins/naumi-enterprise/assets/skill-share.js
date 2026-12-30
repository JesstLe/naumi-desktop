/**
 * Naumi 同事按钉钉花名互传技能 —— 桌面端实时收件确认卡片 UI
 *
 * 设计原则：
 * - 零打扰：收件箱为空时不渲染任何界面元素；
 * - 可审阅再启用：清晰展示发送人（花名·部门）、文件清单、大小、是否含可执行脚本与 SKILL.md 摘要，
 *   经接收方点击「收下并启用 / 覆盖更新」后才验签落盘并热加载生效。
 */

function formatBytes(bytes){
  const n=Number(bytes)||0;
  if(n<1024)return `${n} B`;
  if(n<1024*1024)return `${(n/1024).toFixed(1)} KB`;
  if(n<1024*1024*1024)return `${(n/(1024*1024)).toFixed(1)} MB`;
  return `${(n/(1024*1024*1024)).toFixed(2)} GB`;
}

function formatRelativeTime(raw){
  if(!raw)return '刚刚';
  const ts=Date.parse(String(raw).replace(' ','T'));
  if(!Number.isFinite(ts))return '';
  const diffSec=Math.max(0,Math.floor((Date.now()-ts)/1000));
  if(diffSec<60)return '刚刚';
  if(diffSec<3600)return `${Math.floor(diffSec/60)} 分钟前`;
  if(diffSec<86400)return `${Math.floor(diffSec/3600)} 小时前`;
  return `${Math.floor(diffSec/86400)} 天前`;
}

const ERROR_TEXT={
  MIDDLE_PLATFORM_SKILL_INTEGRITY_FAILED:'技能包完整性校验未通过，未写入本机，请让对方重新发送。',
  MIDDLE_PLATFORM_SKILL_DOWNLOAD_FAILED:'下载技能归档失败，请检查网络后重试。',
  MIDDLE_PLATFORM_SKILL_ARCHIVE_INVALID:'技能归档格式异常，已阻止安装。',
  MIDDLE_PLATFORM_SKILL_ARCHIVE_UNSAFE_ENTRY:'技能包内包含不安全路径或敏感文件，已拦截安装。',
  MIDDLE_PLATFORM_SKILL_PATH_UNSAFE:'技能路径校验未通过，已阻止写入。',
  MIDDLE_PLATFORM_NOT_CONNECTED:'企业中台尚未连接，请稍后重试。',
};

export function installSkillShareUI(ctx,React,createPortal){
  const mp=globalThis.naumiDesktop?.middlePlatform;
  if(!mp?.skillSharesInbox||!mp?.acceptSkillShare||!mp?.rejectSkillShare)return()=>{};

  const h=React.createElement;
  const {useEffect,useRef,useState}=React;

  function SkillShareInboxOverlay(){
    const [items,setItems]=useState([]);
    const [collapsed,setCollapsed]=useState(false);
    const [expandedId,setExpandedId]=useState('');
    const [busyId,setBusyId]=useState('');
    const [errorById,setErrorById]=useState({});
    const [toast,setToast]=useState('');
    const toastTimerRef=useRef(null);
    const mountedRef=useRef(true);

    const showToast=msg=>{
      if(toastTimerRef.current)clearTimeout(toastTimerRef.current);
      setToast(msg);
      toastTimerRef.current=setTimeout(()=>{if(mountedRef.current)setToast('');},5500);
    };

    const loadInbox=async()=>{
      try{
        const res=await mp.skillSharesInbox('PENDING',30);
        if(!mountedRef.current)return;
        if(res?.ok&&Array.isArray(res.data)){
          setItems(res.data);
        }
      }catch{}
    };

    useEffect(()=>{
      mountedRef.current=true;
      void loadInbox();
      const unsub=mp.onSkillShares?.(ev=>{
        if(!mountedRef.current)return;
        if(ev?.kind==='focus')setCollapsed(false);
        if(ev?.kind==='received'&&ev?.share?.shareId){
          setCollapsed(false);
          setItems(prev=>{
            if(prev.some(x=>x.shareId===ev.share.shareId))return prev;
            return [ev.share,...prev];
          });
        }
        if(ev?.kind==='responded'&&ev?.event?.skillName){
          const statusLabel=ev.event.status==='ACCEPTED'?'已收下并启用':ev.event.status==='REJECTED'?'已忽略':'已更新';
          if(ev.event.recipientFlowerName&&ev.event.status==='ACCEPTED'){
            showToast(`${ev.event.recipientFlowerName} ${statusLabel}你分享的技能《${ev.event.skillName}》`);
          }
        }
        void loadInbox();
      });
      const onFocus=()=>{void loadInbox();};
      window.addEventListener('focus',onFocus);
      const timer=setInterval(()=>{void loadInbox();},120000);
      return()=>{
        mountedRef.current=false;
        unsub?.();
        window.removeEventListener('focus',onFocus);
        clearInterval(timer);
        if(toastTimerRef.current)clearTimeout(toastTimerRef.current);
      };
    },[]);

    const handleAccept=async item=>{
      if(busyId)return;
      setBusyId(item.shareId);
      setErrorById(prev=>({...prev,[item.shareId]:''}));
      try{
        const res=await mp.acceptSkillShare(item.shareId);
        if(!mountedRef.current)return;
        if(!res?.ok){
          setErrorById(prev=>({...prev,[item.shareId]:ERROR_TEXT[res?.error]||'安装失败，请稍后重试。'}));
          return;
        }
        setItems(prev=>prev.filter(x=>x.shareId!==item.shareId));
        setExpandedId(prev=>(prev===item.shareId?'':prev));
        showToast(res.data?.updated
          ?`已覆盖更新技能《${item.skillName}》，下一轮对话立即生效`
          :`已收下并启用技能《${item.skillName}》，下一轮对话可直接使用`);
      }catch{
        if(mountedRef.current)setErrorById(prev=>({...prev,[item.shareId]:'安装技能时网络异常，请重试。'}));
      }finally{
        if(mountedRef.current)setBusyId('');
      }
    };

    const handleReject=async item=>{
      if(busyId)return;
      setBusyId(item.shareId);
      setErrorById(prev=>({...prev,[item.shareId]:''}));
      try{
        const res=await mp.rejectSkillShare(item.shareId);
        if(!mountedRef.current)return;
        if(!res?.ok){
          setErrorById(prev=>({...prev,[item.shareId]:'操作未完成，请稍后重试。'}));
          return;
        }
        setItems(prev=>prev.filter(x=>x.shareId!==item.shareId));
        setExpandedId(prev=>(prev===item.shareId?'':prev));
      }catch{
        if(mountedRef.current)setErrorById(prev=>({...prev,[item.shareId]:'网络异常，请稍后重试。'}));
      }finally{
        if(mountedRef.current)setBusyId('');
      }
    };

    if(!items.length&&!toast)return null;

    const current=items[0]||null;
    const isBusy=Boolean(current&&busyId===current.shareId);
    const isExpanded=Boolean(current&&expandedId===current.shareId);
    const senderName=current?.senderFlowerName||'同事';
    const files=Array.isArray(current?.fileManifest)?current.fileManifest:[];

    const content=h('div',{className:'naumi-sks-dock','aria-live':'polite'},
      toast&&h('div',{className:'naumi-sks-toast',role:'status'},
        h('span',null,toast),
        h('button',{type:'button','aria-label':'关闭提示',onClick:()=>setToast('')},'×'),
      ),
      current&&collapsed&&h('button',{
        type:'button',
        className:'naumi-sks-pill',
        onClick:()=>setCollapsed(false),
      },
        h('span',{className:'naumi-sks-pill-dot','aria-hidden':'true'}),
        h('span',null,`收到 ${items.length} 个同事分享的技能`),
      ),
      current&&!collapsed&&h('section',{
        className:'naumi-sks-card',
        role:'region',
        'aria-label':`来自 ${senderName} 的技能分享`,
        'data-has-scripts':String(Boolean(current.hasScripts)),
      },
        h('header',{className:'naumi-sks-head'},
          h('div',{className:'naumi-sks-avatar','aria-hidden':'true'},senderName.slice(0,1)),
          h('div',{className:'naumi-sks-sender'},
            h('div',{className:'naumi-sks-sender-line'},
              h('strong',null,senderName),
              current.senderDeptName&&h('span',null,current.senderDeptName),
            ),
            h('div',{className:'naumi-sks-sub'},`给你分享了一个 Naumi 技能 · ${formatRelativeTime(current.createTime)}`),
          ),
          h('div',{className:'naumi-sks-head-actions'},
            items.length>1&&h('span',{className:'naumi-sks-counter'},`1 / ${items.length}`),
            h('button',{
              type:'button',
              className:'naumi-sks-icon-btn',
              title:'先收起',
              'aria-label':'先收起技能提醒',
              onClick:()=>setCollapsed(true),
            },'—'),
          ),
        ),
        h('div',{className:'naumi-sks-body'},
          h('div',{className:'naumi-sks-title-row'},
            h('h3',{className:'naumi-sks-title'},current.skillName||current.skillSlug),
            h('span',{className:'naumi-sks-slug'},current.skillSlug),
          ),
          h('div',{className:'naumi-sks-badges'},
            current.hasScripts
              ?h('span',{className:'naumi-sks-badge script'},'含可执行脚本 · 请确认来源')
              :h('span',{className:'naumi-sks-badge safe'},'纯指令技能'),
            h('span',{className:'naumi-sks-badge meta'},`${current.fileCount||1} 个文件 · ${formatBytes(current.totalBytes||current.archiveBytes)}`),
            current.alreadyInstalled&&h('span',{className:'naumi-sks-badge update'},'本机已有同名技能'),
          ),
          current.note&&h('div',{className:'naumi-sks-note'},`“${current.note}”`),
          current.description&&h('p',{className:'naumi-sks-desc'},current.description),
          (files.length>0||current.skillMdPreview)&&h('button',{
            type:'button',
            className:'naumi-sks-inspect-toggle',
            'aria-expanded':String(isExpanded),
            onClick:()=>setExpandedId(isExpanded?'':current.shareId),
          },isExpanded?'收起文件与说明 ▲':'查看文件清单与说明 ▼'),
          isExpanded&&h('div',{className:'naumi-sks-inspector'},
            files.length>0&&h('ul',{className:'naumi-sks-file-list'},
              files.slice(0,40).map(f=>h('li',{key:f.path,className:'naumi-sks-file-item'},
                h('span',{className:'naumi-sks-file-path',title:f.path},f.path),
                f.isScript&&h('span',{className:'naumi-sks-file-tag'},'脚本'),
                h('span',{className:'naumi-sks-file-size'},formatBytes(f.size)),
              )),
              files.length>40&&h('li',{className:'naumi-sks-file-item'},
                h('span',{className:'naumi-sks-file-size'},`… 等共 ${current.fileCount||files.length} 个文件`),
              ),
            ),
            current.skillMdPreview&&h('pre',{className:'naumi-sks-preview'},current.skillMdPreview.slice(0,2400)),
          ),
          errorById[current.shareId]&&h('div',{className:'naumi-sks-error',role:'alert'},errorById[current.shareId]),
        ),
        h('footer',{className:'naumi-sks-foot'},
          h('button',{
            type:'button',
            className:'naumi-sks-btn secondary',
            disabled:isBusy,
            onClick:()=>handleReject(current),
          },'忽略'),
          h('button',{
            type:'button',
            className:'naumi-sks-btn primary',
            disabled:isBusy,
            onClick:()=>handleAccept(current),
          },isBusy?'正在下载启用…':(current.alreadyInstalled?'覆盖更新并启用':'收下并启用')),
        ),
      ),
    );

    return typeof document!=='undefined'&&document.body&&createPortal
      ?createPortal(content,document.body)
      :content;
  }

  return ctx.slots.inject('main',()=>ctx.slots.register({
    name:'main',
    id:'naumi-skill-share-inbox',
    order:90,
  },SkillShareInboxOverlay));
}
