'use strict';

/**
 * 固定、只读的电商商品页竞品主评提取脚本（仅限淘宝/天猫/京东白名单域名）
 *
 * 安全边界：
 * - 绝不接受模型传入的任意表达式；
 * - 绝不读取 document.cookie / localStorage / sessionStorage 或发起写操作/自动提交；
 * - 仅从当前已打开的页面 DOM 与公开脚本数据中提取「主评正文 + 主评实拍图 + 登录/风控状态」；
 * - 过滤追评正文/追评图与买家头像/勋章/小图标，保持与中台 mkt_competitor_review 契约一致。
 */
const REVIEW_HOST_PATTERN = /(^|\.)(taobao\.com|tmall\.com|jd\.com)$/i;

function isSupportedReviewUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && REVIEW_HOST_PATTERN.test(u.hostname);
  } catch {
    return false;
  }
}

const extractReviewsScript = `(() => {
  const host = String(location.hostname || '').toLowerCase();
  if (!/(^|\\.)(taobao\\.com|tmall\\.com|jd\\.com)$/i.test(host)) {
    return { error: 'BROWSER_REVIEW_HOST_UNSUPPORTED' };
  }
  const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const followupMarkerIndex = (value) => {
    const raw = String(value || '');
    const match = raw.match(/(^|[\\s。！？!?；;，,])(?:(?:(?:使用|收货|购买)?\\s*\\d+\\s*(?:天|日|个月|月)后\\s*)(?:追评|追加(?:评价|评论))\\s*[:：]?|(?:追评|追加(?:评价|评论))\\s*[:：])/i);
    return match ? Number(match.index || 0) + String(match[1] || '').length : -1;
  };
  const primaryReviewText = (value) => {
    const raw = String(value || '');
    const idx = followupMarkerIndex(raw);
    return (idx >= 0 ? raw.slice(0, idx) : raw).trim();
  };
  const reviewText = (value) => {
    const text = clean(primaryReviewText(value));
    const stripCounters = (input) => String(input || '').replace(/^(?:【[^】]{1,80}】\\s*)+(?:\\d+\\s+){2,3}(?=\\S)/, '').replace(/^(?:\\d+\\s+){2,3}(?=\\S)/, '').trim();
    const purchasePrefix = /(?:已购|购买规格|规格|颜色分类)[:：]?/;
    if (!purchasePrefix.test(text) || !(/20\\d{2}[-/.年]\\d{1,2}[-/.月]\\d{1,2}/.test(text) || purchasePrefix.test(text.slice(0, 12)))) return stripCounters(text);
    const unitPattern = /\\d+(?:\\.\\d+)?\\s*(?:片|粒|瓶|盒|袋|支|件|包|罐|个|套|枚|板|贴|ml|mL|ML|g|kg)/gi;
    const unitCount = (text.match(unitPattern) || []).length;
    const body = text
      .replace(/^[\\s\\S]{0,80}?20\\d{2}[-/.年]\\d{1,2}[-/.月]\\d{1,2}(?:日)?\\s*(?:已购|购买规格|规格|颜色分类)[:：]?\\s*(?:\\d+(?:\\.\\d+)?\\s*(?:片|粒|瓶|盒|袋|支|件|包|罐|个|套|枚|板|贴|ml|mL|ML|g|kg)(?:[/／*×]?(?:瓶装|盒装|袋装|罐装|瓶|盒|袋|支|件|包|罐|套|装))?\\s*)?/i, '')
      .replace(/^(?:已购|购买规格|规格|颜色分类)[:：]?\\s*(?:\\d+(?:\\.\\d+)?\\s*(?:片|粒|瓶|盒|袋|支|件|包|罐|个|套|枚|板|贴|ml|mL|ML|g|kg)(?:[/／*×]?(?:瓶装|盒装|袋装|罐装|瓶|盒|袋|支|件|包|罐|套|装))?\\s*)?/i, '');
    return stripCounters(unitCount >= 2 ? body.replace(/^[^。！？!?]{0,160}?\\d+(?:\\.\\d+)?\\s*(?:片|粒|瓶|盒|袋|支|件|包|罐|个|套|枚|板|贴|ml|mL|ML|g|kg)\\s*/i, '') : body);
  };
  const purchaseInfoText = (value) => {
    const text = clean(value);
    return /(?:已购|购买规格|规格|颜色分类)[:：]?/.test(text) && (/20\\d{2}[-/.年]\\d{1,2}[-/.月]\\d{1,2}/.test(text) || /\\d+(?:\\.\\d+)?\\s*(?:片|粒|瓶|盒|袋|支|件|包|罐|个|套|枚|板|贴|ml|mL|ML|g|kg)/i.test(text));
  };
  const metadataText = (value) => purchaseInfoText(value) || /^(?:20\\d{2}[-/.年]\\d{1,2}[-/.月]\\d{1,2}(?:日)?|已购[:：]?.*|购买规格[:：]?.*|规格[:：]?.*|颜色分类[:：]?.*|匿名买家|匿名用户|有用|回复|追加评价|查看全部|默认好评|\\d+)$/.test(clean(value));
  const absoluteUrl = (value) => {
    const raw = String(value || '').trim();
    if (!raw || raw.startsWith('data:')) return '';
    try {
      const resolved = new URL(raw, location.href).href;
      return /^https?:\\/\\//i.test(resolved) ? resolved : '';
    } catch {
      return '';
    }
  };
  const visible = (element) => {
    if (!element || typeof element.getBoundingClientRect !== 'function') return false;
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(element) : { display: 'block', visibility: 'visible' };
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 2 && rect.height > 2;
  };
  const classText = (element) => clean((element.className || '') + ' ' + (element.id || '') + ' ' + (element.getAttribute ? (element.getAttribute('data-testid') || '') : '')).toLowerCase();
  const followupClassHint = (element) => /(?:^|[\\s_-])(?:append(?:ed|comment|review)?|additional(?:comment|review)?|follow[-_]?up|after[-_]?(?:user[-_]?)?comment)(?:$|[\\s_-])/i.test(classText(element));
  const directElementText = (element) => [...(element?.childNodes || [])].filter((node) => node.nodeType === 3).map((node) => node.textContent || '').join(' ').trim();
  const textualFollowupBoundary = (element) => {
    const direct = directElementText(element);
    const directIndex = followupMarkerIndex(direct);
    if (direct && direct.length <= 220 && directIndex >= 0 && directIndex <= 24) return true;
    const text = String(element?.innerText || '').trim();
    const textIndex = followupMarkerIndex(text);
    return (element?.childElementCount || 0) <= 2 && text.length <= 220 && textIndex >= 0 && textIndex <= 24;
  };
  const firstFollowupBoundary = (root) => {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    if (followupClassHint(root) || textualFollowupBoundary(root)) return root;
    const candidates = [...root.querySelectorAll('*')].filter((el) => visible(el) && (followupClassHint(el) || textualFollowupBoundary(el)));
    candidates.sort((l, r) => l === r ? 0 : (l.compareDocumentPosition(r) & 4) ? -1 : 1);
    return candidates[0] || null;
  };
  const insideFollowupContainer = (element, root) => {
    for (let cur = element; cur && cur !== root; cur = cur.parentElement) {
      if (followupClassHint(cur)) return true;
    }
    return Boolean(root && followupClassHint(root));
  };
  const atOrAfterBoundary = (element, boundary) => {
    if (!boundary) return false;
    if (element === boundary || boundary.contains(element)) return true;
    return Boolean(boundary.compareDocumentPosition(element) & 4);
  };
  const dateFromText = (text) => {
    const m = String(text || '').match(/(20\\d{2})[-/.年](\\d{1,2})[-/.月](\\d{1,2})/);
    return m ? m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0') : '';
  };
  const ratingFromText = (text) => {
    const src = String(text || '');
    const score = src.match(/([1-5](?:\\.\\d)?)\\s*(?:分|星)/);
    if (score) return score[1];
    if (/差评/.test(src)) return '1';
    if (/中评/.test(src)) return '3';
    if (/好评|非常满意|满意/.test(src)) return '5';
    return '';
  };
  const blockedReviewImageUrl = (url) => /sns\\.m\\.taobao\\.com\\/avatar|bizCode=taobao_avatar|(?:^|[\\/?_.=-])(?:avatar|headimg|headpic|portrait|profile|credit|rank|level|badge|medal|icon|logo|sprite|qrcode)(?:[\\/?_.=&-]|$)|-2-tps-(?:80-80|92-45|145-145|160-160)\\.(?:png|webp)/i.test(String(url || ''));
  const reviewImageUrl = (value) => {
    const url = absoluteUrl(value);
    return url && !blockedReviewImageUrl(url) ? url : '';
  };
  const imageContextText = (image) => {
    const nodes = [];
    for (let node = image, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) nodes.push(classText(node));
    return nodes.join(' ');
  };
  const reviewMediaImage = (image) => {
    const url = reviewImageUrl(image.currentSrc || image.src || image.dataset?.src || image.dataset?.lazyload);
    if (!url) return '';
    const context = imageContextText(image);
    const mediaContext = /(?:^|\\s|[-_])(?:album|photo|picture|media|video|晒图|评价图)(?:$|\\s|[-_])|(?:comment|review|rate)[-_ ]*(?:image|photo|pic|media)|(?:image|photo|pic|media)[-_ ]*(?:list|wrap|grid|viewer|preview|content)/i.test(context);
    const accountContext = /avatar|user(?:name|info)?|header|profile|credit|level|rank|badge|member|medal|icon|logo|filter|tip/i.test(context);
    if (accountContext && !mediaContext) return '';
    const rect = image.getBoundingClientRect();
    const marketplaceRateImage = /(?:-0-rate(?:_|\\.|~)|rate_livephoto)/i.test(url);
    if (!mediaContext && !marketplaceRateImage && (Math.min(rect.width, rect.height) < 56 || Math.min(image.naturalWidth || 0, image.naturalHeight || 0) < 100)) return '';
    return url;
  };
  const imagesFromNode = (node) => {
    const boundary = firstFollowupBoundary(node);
    return [...new Set([...node.querySelectorAll('img')]
      .filter((img) => !insideFollowupContainer(img, node) && !atOrAfterBoundary(img, boundary))
      .map(reviewMediaImage).filter(Boolean))];
  };
  const reviewTextFromNode = (node) => {
    const contentCandidates = [...node.querySelectorAll('div,p,span')].filter(visible).map((el) => {
      const hint = classText(el);
      const text = reviewText(el.textContent);
      const exactContent = /(?:^|\\s|[-_])content(?:--|$|\\s|[-_])|(?:comment|review|rate|feedback)[-_ ]*(?:content|text|con)(?:--|$|\\s|[-_])/i.test(hint);
      const excluded = /sku|spec|purchase|bought|buyer|user|name|avatar|date|time|toolbar|action|reply|append/i.test(hint);
      const rect = el.getBoundingClientRect();
      return { text, exactContent, excluded, area: rect.width * rect.height };
    }).filter((entry) => entry.exactContent && !entry.excluded && entry.text.length >= 5 && entry.text.length <= 800 && !metadataText(entry.text))
      .sort((l, r) => l.area - r.area || l.text.length - r.text.length);
    if (contentCandidates.length) return contentCandidates[0].text;
    const lines = String(node.innerText || '').split(/\\n+/).map(reviewText).filter((line) => line.length >= 5 && !metadataText(line));
    return lines.sort((l, r) => r.length - l.length)[0] || '';
  };
  const reviewPanelRoot = () => {
    const modalCandidates = [...document.querySelectorAll("[role='dialog'],[aria-modal='true'],aside,section,div")].filter((node) => {
      if (!visible(node)) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width < 480 || rect.height < 320) return false;
      const text = clean(node.innerText).slice(0, 5000);
      return /用户评价/.test(text) && /(默认排序|款式筛选|图\\/视频|追评)/.test(text) && !/问大家/.test(text.slice(0, 180));
    });
    modalCandidates.sort((l, r) => {
      const lr = l.getBoundingClientRect();
      const rr = r.getBoundingClientRect();
      const lf = ['fixed', 'sticky'].includes(getComputedStyle(l).position) ? 0 : 1;
      const rf = ['fixed', 'sticky'].includes(getComputedStyle(r).position) ? 0 : 1;
      return lf - rf || lr.width * lr.height - rr.width * rr.height;
    });
    return modalCandidates[0] || null;
  };
  const productTitle = clean(document.title).replace(/[-_].*?(天猫|淘宝网|京东).*$/i, '');
  const objectReviews = (value, output, seen, depth = 0) => {
    if (depth > 10 || value == null || output.length >= 100) return;
    if (Array.isArray(value)) {
      value.slice(0, 400).forEach((item) => objectReviews(item, output, seen, depth + 1));
      return;
    }
    if (typeof value !== 'object') return;
    const recordType = clean(value.commentType || value.reviewType || value.rateTypeName || value.type || value.bizType).toLowerCase();
    if (/append|additional|followup|follow-up|aftercomment|追评|追加/.test(recordType)) return;
    const text = reviewText(value.rateContent || value.content || value.commentContent || value.reviewContent || value.feedback || value.buyerComment || value.comment || value.text);
    const rawImages = value.pics || value.images || value.photos || value.imageList || value.commentImages || [];
    const images = (Array.isArray(rawImages) ? rawImages : []).map((im) => reviewImageUrl(typeof im === 'string' ? im : im?.url || im?.imgUrl || im?.src)).filter(Boolean);
    if (text.length >= 5 || images.length) {
      const review = {
        text,
        rating: clean(value.score || value.star || value.rating || value.rateType),
        date: dateFromText(value.rateDate || value.creationTime || value.commentTime || value.date || value.feedbackDate),
        images: [...new Set(images)].slice(0, 12),
        productTitle: clean(value.referenceName || value.productName || value.itemTitle) || productTitle,
      };
      const sig = review.text + '|' + review.date + '|' + review.images.join('|');
      if (!seen.has(sig)) { seen.add(sig); output.push(review); }
    }
    Object.entries(value).slice(0, 200).forEach(([key, item]) => {
      if (/append|additional|followup|afterUserComment|afterComment|追评|追加/i.test(String(key))) return;
      objectReviews(item, output, seen, depth + 1);
    });
  };

  const panel = reviewPanelRoot();
  const root = panel || document;
  const output = [];
  const seen = new Set();

  // 1. DOM 评价卡片提取
  const candidates = [...root.querySelectorAll('article,li,section,div')].filter((node) => {
    if (!visible(node)) return false;
    const hint = classText(node);
    const text = clean(node.innerText);
    if (text.length < 5 || text.length > 900) return false;
    const hinted = /comment|review|rate|evaluate|feed|评价|评论/.test(hint);
    const dated = /20\\d{2}[-/.年]\\d{1,2}[-/.月]\\d{1,2}/.test(text);
    const hasPhoto = imagesFromNode(node).length > 0;
    return hinted && (dated || hasPhoto || text.length < 320);
  });
  candidates.sort((l, r) => l.getBoundingClientRect().height - r.getBoundingClientRect().height);
  const keptNodes = [];
  for (const node of candidates) {
    if (output.length >= 100) break;
    if (keptNodes.some((entry) => node.contains(entry))) continue;
    const raw = clean(node.innerText);
    if (followupClassHint(node) || (followupMarkerIndex(node.innerText) === 0 && !imagesFromNode(node).length)) continue;
    const text = reviewTextFromNode(node);
    const images = [...new Set(imagesFromNode(node))].slice(0, 12);
    if (!text && !images.length) continue;
    const review = { text, rating: ratingFromText(raw), date: dateFromText(raw), images, productTitle };
    const sig = review.text + '|' + review.date + '|' + review.images.join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    keptNodes.push(node);
    output.push(review);
  }

  // 2. 页面内嵌公开 JSON 补充
  for (const script of [...(document.scripts || [])].slice(0, 120)) {
    if (output.length >= 100) break;
    const text = String(script.textContent || '').trim();
    if (text.length < 20 || text.length > 2000000 || !/comment|rateContent|creationTime|评价|评论/i.test(text)) continue;
    const tries = [];
    if (/^[\\[{]/.test(text)) tries.push(text);
    const fb = text.indexOf('{');
    const lb = text.lastIndexOf('}');
    if (fb >= 0 && lb > fb) tries.push(text.slice(fb, lb + 1));
    for (const candidate of tries) {
      try { objectReviews(JSON.parse(candidate), output, seen); break; } catch {}
    }
  }

  const pageText = clean(document.body?.innerText).slice(0, 120000);
  const loginRequired = /登录后查看|请先登录|账号登录|扫码登录/.test(pageText);
  const blocked = /验证码|滑动验证|访问受限|操作频繁|安全验证/.test(pageText);
  const totalMatch = pageText.match(/(?:用户评价|累计评价|商品评价)\\s*[·•：(（]?\\s*(\\d{1,7})\\+?/);
  const reportedTotal = totalMatch ? Number(totalMatch[1]) : 0;
  const reviews = output.slice(0, 100);
  return {
    platform: host.endsWith('jd.com') ? 'jd' : 'taobao',
    title: clean(document.title),
    url: location.href,
    panelOpen: Boolean(panel),
    reportedTotal,
    loginRequired,
    blocked,
    extractedCount: reviews.length,
    withImageCount: reviews.filter((r) => r.images && r.images.length > 0).length,
    reviews,
  };
})()`;

module.exports = {
  REVIEW_HOST_PATTERN,
  isSupportedReviewUrl,
  extractReviewsScript,
};
