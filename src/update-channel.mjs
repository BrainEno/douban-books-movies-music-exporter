// 更新通道（第 12 轮 T1/T2）：油猴脚本的"自动更新"不是我们能自己实现的 —— 管理器
// 按 @updateURL 查版本、按 @downloadURL 取新代码，用户点一下确认才装。
// 我们能做的是把这三件事变清楚：① 让检查只下载几百字节的头部（script.meta.js）；
// ② 让用户看见自己这份到底绑没绑上更新源；③ 把"检查失败"如实报出来。
//
// 这里只放纯函数（不碰 DOM / GM），因此在 Node 里可直接单测；
// 面板文案与网络调用留在 userscript-entry.js 里做装配。

/** 仓库 raw 直链前缀（不带分支名，拼上 `main/…` 或 `vX.Y.Z/…`）。 */
export const RAW_BASE =
  'https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/';

/** 只装 GitHub 托管的脚本时才认为"绑定了官方更新源"。 */
export const OFFICIAL_HOSTS = ['raw.githubusercontent.com', 'github.com'];

/** jsDelivr 镜像：国内直连 GitHub raw 不稳时的备用安装/更新源。 */
export const JSDELIVR_BASE =
  'https://cdn.jsdelivr.net/gh/BrainEno/douban-books-movies-music-exporter@';

/**
 * 从 `// ==UserScript== … // ==/UserScript==` 头部块里取一个指令的值。
 * 只认头部块内的行，避免脚本正文里出现的同名字符串被当成元数据；
 * 指令行必须是 "// @xxx 值" 的单空格写法（本仓库头部一直是这样），
 * 这样注释里缩进的 "//   @updateURL ..." 说明不会被误读成指令。
 */
export function readMetaDirective(headerText, directive) {
  const block = String(headerText || '').match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  if (!block) return '';
  const esc = String(directive).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 值用 (.+?) 而不是 (\S+)：@name / @description 里本来就有空格。
  const m = block[1].match(new RegExp('^// ' + esc + '\\s+(.+?)\\s*$', 'm'));
  return m ? m[1].trim() : '';
}

/**
 * 版本号比较：只比数字段（本仓库一直是 `主.次.修订`，没有预发布后缀）。
 * 非数字段一律按 0 处理，返回 -1 / 0 / 1。
 */
export function compareVersions(a, b) {
  const parts = (v) => String(v || '').trim().replace(/^v/i, '').split('.').map((n) => {
    const num = parseInt(n, 10);
    return Number.isFinite(num) ? num : 0;
  });
  const left = parts(a);
  const right = parts(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const l = left[i] || 0;
    const r = right[i] || 0;
    if (l > r) return 1;
    if (l < r) return -1;
  }
  return 0;
}

/**
 * 判定这份安装"能不能自动更新"。
 * 依据是管理器实际记录的元数据（GM_info.script.updateURL），不是我们代码里写了什么 ——
 * 粘贴新建的脚本没有更新源，这一点必须让用户看见（否则他会以为已经自动跟进了）。
 *
 * @param {{version?:string, updateUrl?:string, downloadUrl?:string, name?:string, namespace?:string}} info
 */
export function describeInstallChannel(info) {
  const meta = info || {};
  const version = String(meta.version || '').trim();
  const updateUrl = String(meta.updateUrl || '').trim();
  const downloadUrl = String(meta.downloadUrl || '').trim();

  if (!updateUrl && !downloadUrl) {
    return {
      canAutoUpdate: false,
      kind: 'manual',
      version,
      updateUrl: '',
      downloadUrl: '',
      // 与 docs/REPORT-ROUND12-PLAN.md T2 的文案对齐：先说后果，再给解法
      label: '\u624b\u52a8\u7c98\u8d34\u5b89\u88c5\uff08\u4e0d\u4f1a\u81ea\u52a8\u66f4\u65b0\uff09',
      detail:
        '\u8fd9\u4efd\u662f\u65b0\u5efa\u811a\u672c\u7c98\u8d34\u8fdb\u6765\u7684\uff0c\u6ca1\u6709\u7ed1\u5b9a\u66f4\u65b0\u6e90\uff0c'
        + '\u4ee5\u540e\u6bcf\u6b21\u53d1\u7248\u90fd\u5f97\u518d\u7c98\u4e00\u6b21\u3002'
        + '\u7528\u4e0b\u9762\u7684\u5b89\u88c5\u94fe\u63a5\u91cd\u88c5\u4e00\u6b21\u5c31\u80fd\u81ea\u52a8\u8ddf\u8fdb'
        + '\uff08\u5bfc\u51fa\u65b9\u6848\u3001\u65ad\u70b9\u5b58\u6863\u90fd\u4e0d\u4f1a\u4e22\uff09\u3002',
    };
  }

  let host = '';
  try {
    host = new URL(updateUrl || downloadUrl).host;
  } catch (_) {
    host = '';
  }
  const official = OFFICIAL_HOSTS.includes(host);
  const checksMeta = /\.meta\.js(?:\?|$)/.test(updateUrl);

  if (official) {
    return {
      canAutoUpdate: true,
      kind: 'official',
      version,
      host,
      updateUrl,
      downloadUrl,
      metaChannel: checksMeta,
      label: '\u5df2\u7ed1\u5b9a GitHub \u66f4\u65b0\u6e90',
      detail: checksMeta
        ? '\u66f4\u65b0\u68c0\u67e5\u53ea\u62c9\u51e0\u767e\u5b57\u8282\u7684\u5934\u90e8\uff0c\u6709\u65b0\u7248\u624d\u4e0b\u8f7d\u5168\u6587\u3002'
        : '\u66f4\u65b0\u6e90\u6307\u5411\u5168\u6587\u4ea7\u7269\uff08\u6bd4\u5934\u90e8\u66f4\u8d39\u6d41\u91cf\uff0c\u4f46\u540c\u6837\u80fd\u81ea\u52a8\u66f4\u65b0\uff09\u3002',
    };
  }

  return {
    canAutoUpdate: true,
    kind: 'third-party',
    version,
    host,
    updateUrl,
    downloadUrl,
    metaChannel: checksMeta,
    label: '\u7b2c\u4e09\u65b9\u6e20\u9053\uff1a' + (host || '\u672a\u77e5\u5730\u5740'),
    detail: '\u80fd\u81ea\u52a8\u66f4\u65b0\uff0c\u4f46\u66f4\u65b0\u6e90\u4e0d\u5728\u4ed3\u5e93\u76f4\u94fe\u4e0a\uff0c'
      + '\u662f\u5426\u51c6\u65f6\u53d6\u51b3\u4e8e\u90a3\u4e2a\u6258\u7ba1\u5e73\u53f0\u3002',
  };
}

/**
 * "检查更新"的结果文案（status：current / available / ahead / failed）。
 * 硬约束：**任何失败都不许写成"已是最新"** —— 那会让用户停在一个他自己以为最新的版本上，
 * 正是本项目最忌讳的静默谎。
 *
 * 刻意没有"版本号相同但内容不同"这一态：检查通道只下载头部（这正是它的意义），
 * 拿不到全文就没法比内容，猜出来只会误报。真遇到这种情况由 GitHub raw 的缓存 TTL 自愈。
 */
export function formatUpdateCheck(result) {
  const r = result || {};
  if (r.status === 'current') {
    return {
      tone: 'ok',
      text: `\u5df2\u662f\u6700\u65b0\u7248\uff08v${r.version}\uff09`,
    };
  }
  if (r.status === 'ahead') {
    // 本地构建 / main 被回滚时会出现"线上比本机旧"。这也是一种"查到了"，
    // 不能混进 current，否则用户以为通道正常而实际上仓库落后了。
    return {
      tone: 'warn',
      text: `\u7ebf\u4e0a\u6700\u65b0\u53ea\u6709 v${r.latest}\uff0c\u4f4e\u4e8e\u5f53\u524d v${r.version}`
        + '\uff08\u672c\u5730\u6784\u5efa\u6216\u4ed3\u5e93\u5206\u652f\u843d\u540e\uff0c\u4e0d\u662f\u9519\u8bef\uff09\u3002',
    };
  }
  if (r.status === 'available') {
    return {
      tone: 'new',
      text: `\u53d1\u73b0\u65b0\u7248 v${r.latest}\uff08\u5f53\u524d v${r.version}\uff09\u2014\u2014 `
        + '\u70b9\u300c\u5347\u7ea7\u300d\u7531\u7ba1\u7406\u5668\u5b8c\u6210\u5b89\u88c5\uff0c\u6211\u4eec\u4e0d\u4f1a\u81ea\u5df1\u6539\u4ee3\u7801\u3002',
      downloadUrl: r.downloadUrl || '',
    };
  }
  const reason = r.reason || (r.httpStatus ? `HTTP ${r.httpStatus}` : '\u672a\u77e5\u539f\u56e0');
  return {
    tone: 'error',
    failed: true,
    text: `\u68c0\u67e5\u66f4\u65b0\u5931\u8d25\uff08${reason}\uff09\u2014\u2014 \u8fd9\u4e0d\u4ee3\u8868\u5df2\u662f\u6700\u65b0\u3002`
      + '\u53ef\u80fd\u662f\u7f51\u7edc / \u88ab\u5899\uff0c\u6362\u4e0b\u9762\u7684\u5907\u7528\u5730\u5740\u518d\u8bd5\u3002',
    fallbacks: r.fallbacks || [],
  };
}

/** 备用安装/更新地址（GitHub raw 拉不动时用；jsDelivr 有小小时级缓存）。 */
export function updateFallbacks() {
  return [
    { label: 'jsDelivr \u955c\u50cf\uff08\u56fd\u5185\u66f4\u7a33\uff09', url: `${JSDELIVR_BASE}main/script.user.js` },
    { label: 'GitHub \u53d1\u5e03\u9875\uff08\u60f3\u7559\u5728\u67d0\u4e00\u7248\uff09', url: 'https://github.com/BrainEno/douban-books-movies-music-exporter/releases' },
  ];
}
