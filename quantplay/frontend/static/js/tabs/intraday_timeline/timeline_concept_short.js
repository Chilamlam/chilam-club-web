/**
 * 盯盘页色条里的题材短名（2026-11-30 用户定）：右栏涨跌分布条（timeline_speed_breadth.js）与中栏今日拉升题材条（timeline_abn_strip.js）共用。
 * 格子窄，名字要短，但不能截得莫名其妙——原来一律截前 4 个字，汽车零部件 → 汽车零部、VR/AR/MR → VR/A、DeepSeek → Deep。
 *
 * short(name)：正常写法。去掉结尾的「概念」后，宽度不超过 4 个汉字（英文、数字按 0.6 个汉字算）就照写（华为概念 → 华为，POE胶膜、AI PC 照写）；
 *   超了先查简称表 SHORT，表里没有的按通用规则缩，缩到够短就停：
 *   1. 去掉不影响辨认的后缀：产业链、板块、自治区（连同民族名）、一体化、增长、重组（比亚迪产业链 → 比亚迪，一季报增长 → 一季报）；
 *   2. 有斜杠取第一段（VR/AR/MR → VR，CPO/MPO → CPO）；
 *   3. 五个字以上的纯汉字名去掉结尾的类别字：化、站、板、车、机、体、网、器（西藏水电站 → 西藏水电，新型工业化 → 新型工业）；
 *   4. 还长：纯英文、数字的名字整个保留、不拆（DeepSeek、TOPCon）；汉字与英文混写的取开头那一段（SOFC电池 → SOFC，AGV机器人 → AGV）；
 *      纯汉字取前两个字（中文词多是两个字，截成三四个字常常是半个词）。
 * labels(name)：从好到差的几种写法，色条按格子宽度挑第一个写得下的：正常写法，再接简称表里写的应急简称。
 *   不做机械截断——2026-11-30 拿全库试过，不超宽的名字一律截成前两个字时一大半莫名其妙
 *   （商业航天 → 商业，金属铜 / 金属钨 → 金属，英伟达 → 英伟，元宇宙 → 元宇），所以写不下又没有应急简称的就不上条。
 * 简称表 SHORT 收两类（2026-11-30 用开盘啦 2024 年以来全部 466 个涨停原因逐个核过）：
 *   超宽、通用规则缩得不好的长名字（汽车零部件 → 汽车零件 / 汽零）；不超宽、但有约定俗成简称的常见题材（消费电子 → 消电，医疗器械 → 医械）。
 * 以后出现新名字先走通用规则；缩得不好或想给应急简称时往 SHORT 加一条，值按从好到差排。
 */
window.IntradayTimelineConceptShort = (function () {
    'use strict';

    var MAX_EM = 4;        // 正常写法最多几个汉字宽（英文、数字按 0.6 个）
    var MIN_CHARS = 2;     // 截短后最少几个字
    var LATIN_EM = 0.6;
    // 简称表：原名（含不含结尾「概念」都行）→ 从好到差的写法
    var SHORT = {
        // 超宽、通用规则缩得不好的长名字
        '汽车零部件': ['汽车零件', '汽零'],
        '实控人变更': ['实控变更', '实控'],
        '西部大开发': ['西部开发', '西部'],
        '非金属材料': ['非金属'],
        '互联网金融': ['互联金融', '互金'],
        '可控核聚变': ['核聚变'],
        '中日韩贸易': ['中日韩'],
        '互联网医疗': ['互联医疗'],
        '互联网营销': ['网络营销'],
        '阿尔茨海默': ['阿兹海默'],
        '大圆柱电池': ['大圆柱'],
        '分布式光伏': ['分布光伏'],
        '时空大数据': ['时空数据', '时空'],
        '便携式储能': ['便携储能', '便携'],
        '装配式建筑': ['装配建筑', '装配'],
        '新能源汽车': ['新能源车'],
        '风电零部件': ['风电部件', '风电'],
        '汽车热管理': ['热管理'],
        '半导体设备': ['半导设备'],
        '航空发动机': ['航发'],
        '阿里系AI': ['阿里AI'],
        '腾讯系AI': ['腾讯AI'],
        'AI智能体': ['智能体'],
        // 不超宽、有约定俗成简称的常见题材：格子写不下全名时用
        '人工智能': ['AI'],
        '消费电子': ['消电'],
        '商业航天': ['航天'],
        '有色金属': ['有色'],
        '锂电池': ['锂电'],
        '固态电池': ['固态'],
        '低空经济': ['低空'],
        '食品饮料': ['食饮'],
        '医疗器械': ['医械'],
        '稀土永磁': ['稀土'],
        '脑机接口': ['脑机'],
        '国企改革': ['国改'],
        '并购重组': ['并购'],
        '智能驾驶': ['智驾'],
        '华为海思': ['海思'],
        '华为昇腾': ['昇腾'],
        '文化传媒': ['传媒'],
        '石油石化': ['石化'],
        '基础建设': ['基建'],
        '数据中心': ['IDC'],
        '智能电网': ['电网'],
        '海洋经济': ['海洋'],
        '燃气轮机': ['燃机'],
        '轨道交通': ['轨交'],
        '房地产': ['地产'],
        '量子科技': ['量子'],
        '体育产业': ['体育'],
        '绿色电力': ['绿电'],
        '网络安全': ['网安'],
        '汽车整车': ['整车'],
        '工业母机': ['母机'],
        '电气设备': ['电气'],
        '光通信': ['光通'],
        '服装家纺': ['纺服'],
        'ST板块': ['ST'],
        'ST摘帽': ['摘帽'],
        '中报增长': ['中报'],
        '年报增长': ['年报'],
        '业绩增长': ['业绩'],
    };
    var SUFFIXES = [/产业链$/, /板块$/, /(壮族|回族|维吾尔)?自治区$/, /一体化$/, /增长$/, /重组$/];
    var TAIL = '化站板车机体网器';

    function isHanChar(ch) { return ch.charCodeAt(0) > 255; }

    /** 宽度：汉字 1，英文、数字、符号 0.6。 */
    function em(text) {
        return Array.from(text).reduce(function (w, ch) { return w + (isHanChar(ch) ? 1 : LATIN_EM); }, 0);
    }

    function isAllHan(text) { return Array.from(text).every(isHanChar); }

    function isAllLatin(text) { return Array.from(text).every(function (ch) { return !isHanChar(ch); }); }

    /** 汉字、非汉字交替的段：AGV机器人 → [AGV, 机器人]。 */
    function runsOf(text) {
        var runs = [];
        Array.from(text).forEach(function (ch) {
            var han = isHanChar(ch);
            var last = runs[runs.length - 1];
            if (last && last.han === han) last.text += ch;
            else runs.push({han: han, text: ch});
        });
        return runs;
    }

    function base(name) {
        var text = String(name == null ? '' : name).trim();
        return text.replace(/概念$/, '') || text;
    }

    function tableOf(name) {
        var text = String(name == null ? '' : name).trim();
        return SHORT[text] || SHORT[base(text)] || null;
    }

    function longEnough(text) { return Array.from(text).length >= MIN_CHARS; }

    /** 通用规则缩一个超宽的名字（见文件头 1～4）。 */
    function byRules(text) {
        var t = text;
        for (var i = 0; i < SUFFIXES.length; i++) {
            var u = t.replace(SUFFIXES[i], '');
            if (u !== t && longEnough(u)) {
                t = u;
                if (em(t) <= MAX_EM) return t;
            }
        }
        if (t.indexOf('/') > 0) {
            var head = t.split('/')[0].trim();
            if (longEnough(head)) {
                t = head;
                if (em(t) <= MAX_EM) return t;
            }
        }
        var chars = Array.from(t);
        if (isAllHan(t) && chars.length >= 5 && TAIL.indexOf(chars[chars.length - 1]) >= 0) {
            t = chars.slice(0, -1).join('');
            if (em(t) <= MAX_EM) return t;
        }
        if (isAllLatin(t)) return t;
        var first = runsOf(t)[0].text;
        if (!isAllHan(t) && longEnough(first) && (!isHanChar(first) || em(first) <= MAX_EM)) return first;
        return Array.from(isAllHan(t) || !longEnough(first) ? t : first).slice(0, MIN_CHARS).join('');
    }

    /** 正常写法。 */
    function short(name) {
        var text = base(name);
        if (em(text) <= MAX_EM) return text;
        var table = tableOf(name);
        return table ? table[0] : byRules(text);
    }

    /** 从好到差的写法（去重，第一种总在）：正常写法，再接简称表里的应急简称。 */
    function labels(name) {
        var out = [short(name)];
        (tableOf(name) || []).forEach(function (t) { if (t && out.indexOf(t) < 0) out.push(t); });
        return out;
    }

    return {short: short, labels: labels, em: em, SHORT: SHORT, MAX_EM: MAX_EM, MIN_CHARS: MIN_CHARS};
})();
