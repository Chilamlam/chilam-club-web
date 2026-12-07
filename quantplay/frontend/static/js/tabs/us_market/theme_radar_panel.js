/**
 * 美股「主线雷达」工作区（2026-10-03 总方案 S2；同日按用户反馈重做版式）：哪些方向在走主线、
 * 处在启动/加速/分歧/退潮哪一档。
 *
 * 版式：顶部四档状态总览（点名字即选中）→ 左侧排名表（20 日强度条 + 近 10 日排名走势小图）→
 * 右侧选中方向的详情卡（指标块、分条的判定依据、排名走势图、成员表）。标题栏带字号增减与分模块的帮助卡片。
 *
 * 数据：/api/us_market/theme_radar（收盘强度表 + 实时模式的盘中叠加）与
 * /api/us_market/theme_radar/members（单个方向的成员）。规则真相源在后端 us_stock/domain/theme_radar.py，
 * 这里只展示，不再算一遍；判定依据直接拆分后端写好的状态理由，数字与后端一致。
 */
(function (root) {
    'use strict';

    function color(name) {
        return root.QP && typeof root.QP.c === 'function' ? root.QP.c(name) : 'currentColor';
    }

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function num(value) {
        if (value == null || value === '') return null;
        var number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function pct(value, digits) {
        var number = num(value);
        if (number == null) return '—';
        return (number > 0 ? '+' : '') + number.toFixed(digits == null ? 1 : digits) + '%';
    }

    function signColor(value) {
        var number = num(value);
        if (number == null) return color('GREY_8');
        return number > 0 ? color('RED_HEAVY') : (number < 0 ? color('GREEN_HEAVY') : color('GREY_HEAVY'));
    }

    function shortDay(value) {
        var text = String(value || '');
        return text.length >= 10 ? text.slice(5, 7) + '/' + text.slice(8, 10) : text;
    }

    // 状态：启动紫、加速红、分歧橙、退潮绿（与 A 股情绪周期配色同义）；口径与后端 classify 一致。
    var STATUS = {
        '启动': {tone: 'PURPLE_HEAVY', rule: '最近才从后面冲进前 5'},
        '加速': {tone: 'RED_HEAVY', rule: '在前 5，还在往上走'},
        '分歧': {tone: 'ORANGE_VERY_HEAVY', rule: '在前 5，但开始冲高回落或转弱'},
        '退潮': {tone: 'GREEN_HEAVY', rule: '前几天还强，现在掉下来了'},
    };
    var STATUS_ORDER = ['启动', '加速', '分歧', '退潮'];
    var SOURCE_NAME = {futu_concept: '富途概念', catalog: '我们的方向'};
    var SESSION_NAME = {pre: '盘前', regular: '盘中', after: '盘后', overnight: '夜盘', closed: '休市快照'};
    var TABLE_TOP = 15;
    var FONT_KEY = 'us-market-theme-radar-font-size-v1';
    var FONT_DEFAULT = 14;
    var FONT_MIN = 12;
    var FONT_MAX = 20;
    var SELECTED_KEY = 'us-market-theme-radar-selected-v1';

    var HELP_HTML = '<div class="qp-help-title">主线雷达怎么看</div>'
        + '<div class="qp-help-intro">按板块算强弱，看哪几条主线在走、走到哪一步，用来决定盯谁。</div>'
        + '<div class="qp-help-list">'
        + '<div class="qp-help-item"><span class="qp-help-key">超额</span><span class="qp-help-desc">个股涨幅减去美股整体的涨幅，就是它比大盘多涨了多少。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">5 / 20 日强度</span><span class="qp-help-desc">板块最近 5 天、20 天累计比大盘多涨了多少。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">共振日</span><span class="qp-help-desc">板块里大部分股票当天一起大涨。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">四种状态</span><span class="qp-help-desc">'
        + STATUS_ORDER.map(function (name) { return '<b>' + name + '</b>：' + STATUS[name].rule; }).join('，')
        + '。</span></div>'
        + '<div class="qp-help-item"><span class="qp-help-key">两种来源</span><span class="qp-help-desc">富途概念是富途的板块，我们的方向是手工整理的、成员更纯。</span></div>'
        + '</div>';
    if (root.HelpPopover && typeof root.HelpPopover.register === 'function') {
        root.HelpPopover.register('us-market-theme-radar-info', HELP_HTML);
    }

    function statusChip(status) {
        if (!status || !STATUS[status]) return '';
        return '<span class="us-radar-status" style="background:' + esc(color(STATUS[status].tone))
            + ';color:' + esc(color('WHITE')) + ';">' + esc(status) + '</span>';
    }

    /** 近 N 日 20 日排名走势：排名越靠前越高；共振日实心点，有状态的日子用状态色。 */
    function rankSpark(history, options) {
        var points = (history || []).filter(function (item) { return num(item.rank) != null; });
        if (points.length < 2) return '';
        var opt = Object.assign({width: 96, height: 26, pad: 4, labels: false}, options || {});
        var worst = Math.max(TABLE_TOP, Math.max.apply(null, points.map(function (item) { return num(item.rank); })));
        var plotTop = opt.pad + (opt.labels ? 14 : 0);
        var plotBottom = opt.height - opt.pad - (opt.labels ? 16 : 0);
        var x = function (index) { return opt.pad + index * (opt.width - 2 * opt.pad) / (points.length - 1); };
        var y = function (rank) { return plotTop + (rank - 1) * (plotBottom - plotTop) / Math.max(1, worst - 1); };
        var line = points.map(function (item, index) {
            return (index ? 'L' : 'M') + x(index).toFixed(1) + ' ' + y(num(item.rank)).toFixed(1);
        }).join(' ');
        var top5 = y(5);
        var svg = '<svg class="us-radar-spark" viewBox="0 0 ' + opt.width + ' ' + opt.height + '" width="' + opt.width
            + '" height="' + opt.height + '" role="img" aria-label="近' + points.length + '日排名走势">'
            + '<rect x="0" y="' + plotTop.toFixed(1) + '" width="' + opt.width + '" height="'
            + Math.max(0, top5 - plotTop).toFixed(1) + '" fill="' + esc(color('RED_HEAVY')) + '" opacity=".06"></rect>'
            + '<path d="' + line + '" fill="none" stroke="' + esc(color('GREY_HEAVY')) + '" stroke-width="1.5"'
            + ' stroke-linejoin="round" stroke-linecap="round"></path>';
        points.forEach(function (item, index) {
            var tone = item.status && STATUS[item.status] ? color(STATUS[item.status].tone)
                : (item.res ? color('RED_HEAVY') : color('GREY_8'));
            var radius = item.res || item.status || index === points.length - 1 ? (opt.labels ? 4 : 2.6) : (opt.labels ? 2.5 : 1.4);
            svg += '<circle cx="' + x(index).toFixed(1) + '" cy="' + y(num(item.rank)).toFixed(1) + '" r="' + radius
                + '" fill="' + esc(item.res || item.status ? tone : color('WHITE')) + '" stroke="' + esc(tone)
                + '" stroke-width="1.2"><title>' + esc(shortDay(item.d) + ' 第 ' + item.rank + ' 名'
                + (item.status ? ' · ' + item.status : '') + (item.res ? ' · 共振' : '')) + '</title></circle>';
            if (opt.labels) {
                svg += '<text x="' + x(index).toFixed(1) + '" y="' + (y(num(item.rank)) - 7).toFixed(1)
                    + '" text-anchor="middle" class="us-radar-spark-rank">' + esc(item.rank) + '</text>'
                    + '<text x="' + x(index).toFixed(1) + '" y="' + (opt.height - 3) + '" text-anchor="middle"'
                    + ' class="us-radar-spark-day">' + esc(shortDay(item.d)) + '</text>';
            }
        });
        return svg + '</svg>';
    }

    function strengthBar(value, scale) {
        var number = num(value);
        if (number == null) return '<span class="us-radar-bar-value">—</span>';
        var width = Math.max(2, Math.min(100, Math.abs(number) / Math.max(scale, 1e-6) * 100));
        return '<span class="us-radar-bar"><span class="us-radar-bar-fill" style="width:' + width.toFixed(0)
            + '%;background:' + esc(signColor(number)) + ';"></span></span>'
            + '<span class="us-radar-bar-value" style="color:' + esc(signColor(number)) + ';">' + esc(pct(number)) + '</span>';
    }

    var THEME_COLS = ['rank_20d', 'theme_name', 'status', 'excess_20d', 'excess_5d', 'today', 'trail', 'leaders'];
    var THEME_STYLE = {
        COL_ORDER: THEME_COLS.slice(),
        HEAD_MAP: {
            rank_20d: '排名', theme_name: '方向', status: '状态', excess_20d: '20日强度',
            excess_5d: '5日强度', today: '收盘日超额', trail: '近10日排名', leaders: '龙头（近5日超额）',
        },
        SORTABLE: {rank_20d: 'asc', excess_20d: 'desc', excess_5d: 'desc', today: 'desc'},
        storageKey: 'us-market-theme-radar-sort-v2',
        renderCell: function (col, value, row) {
            if (col === 'rank_20d') {
                return {text: value == null ? '—' : esc(value), bold: true,
                    color: num(value) != null && num(value) <= 5 ? color('RED_WINE_DARK') : color('GREY_HEAVY')};
            }
            if (col === 'theme_name') {
                var tag = row.theme_source === 'catalog' ? '<span class="us-radar-tag" title="手工校准的方向目录（主线跟踪同一份）">我们的方向</span>' : '';
                return {text: '<span class="us-radar-name">' + esc(value) + '</span>' + tag, color: color('BLACK'), align: 'left'};
            }
            if (col === 'status') return {text: statusChip(value) || '<span class="us-radar-muted">—</span>', color: color('BLACK')};
            if (col === 'excess_20d') return {text: strengthBar(value, row.barScale), color: color('BLACK'), align: 'left'};
            if (col === 'excess_5d') return {text: esc(pct(value)), color: signColor(value)};
            if (col === 'today') {
                if (row.live) {
                    return {text: esc(pct(row.live.avg_pct, 2)) + '<span class="us-radar-sub">' + esc(row.live.up) + '/'
                        + esc(row.live.n) + ' 涨</span>', color: signColor(row.live.avg_pct)};
                }
                return {text: esc(pct(value)), color: signColor(value)};
            }
            if (col === 'trail') return {text: rankSpark(row.history), color: color('BLACK')};
            if (col === 'leaders') {
                return {text: (value || []).map(function (item) {
                    return '<span class="us-radar-leader">' + esc(item.ticker) + '<b style="color:'
                        + esc(signColor(item.excess_5d)) + ';">' + esc(pct(item.excess_5d)) + '</b></span>';
                }).join(''), color: color('BLACK'), align: 'left'};
            }
            return {text: esc(value), color: color('BLACK')};
        },
        sortValueExtractor: function (col, value, row) {
            if (col === 'today') return num(row && row.live ? row.live.avg_pct : value);
            return num(value);
        },
    };

    var MEMBER_COLS = ['ticker', 'name', 'live_pct', 'day_pct', 'pct_5d', 'option_turnover'];
    var MEMBER_STYLE = {
        COL_ORDER: MEMBER_COLS.slice(),
        HEAD_MAP: {ticker: '代码', name: '名称', live_pct: '今日实时', day_pct: '收盘日涨跌',
            pct_5d: '近5日', option_turnover: '期权昨额'},
        SORTABLE: {live_pct: 'desc', day_pct: 'desc', pct_5d: 'desc', option_turnover: 'desc'},
        storageKey: 'us-market-theme-radar-members-sort-v1',
        renderCell: function (col, value, row) {
            if (col === 'ticker') return {text: esc(value), color: color('BLUE_HEAVY'), bold: true};
            if (col === 'name') {
                return {text: esc(value) + (row.isLeader ? '<span class="us-radar-tag is-leader">龙头</span>' : ''),
                    color: color('BLACK'), align: 'left'};
            }
            if (col === 'option_turnover') {
                var amount = num(value);
                return {text: amount == null ? '—' : (amount / 1e4).toFixed(0) + '万', color: color('BLACK')};
            }
            return {text: esc(pct(value, 2)), color: signColor(value)};
        },
        sortValueExtractor: function (col, value) { return num(value); },
    };

    /** 后端状态理由按"；"拆成分条，并按内容标上小标题；数字与后端完全一致。 */
    function reasonItems(row) {
        var parts = String(row.status_reason || '').split(/[；;]/).map(function (text) { return text.trim(); })
            .filter(Boolean);
        var items = parts.map(function (text) {
            var key = text.indexOf('共振') >= 0 ? '共振' : (text.indexOf('排名') >= 0 ? '排名'
                : (/跑输|强度|回落/.test(text) ? '动能' : '依据'));
            return {key: key, text: text};
        });
        if (!row.status) {
            items.push({key: '排名', text: '20 日排名第 ' + (row.rank_20d == null ? '—' : row.rank_20d) + ' 名，'
                + '没有满足四种状态的条件，只展示排名与强度'});
        }
        items.push({key: '动能', text: '5 日强度 ' + pct(row.excess_5d) + '，收盘日超额 ' + pct(row.day_excess)
            + '，收盘日跑赢 2% 的成员 ' + Math.round((num(row.breadth) || 0) * 100) + '%'});
        return items;
    }

    function tile(label, value, sub, tone) {
        return '<div class="us-radar-tile"><span class="us-radar-tile-label">' + esc(label) + '</span>'
            + '<span class="us-radar-tile-value" style="color:' + esc(tone || color('BLACK')) + ';">' + esc(value) + '</span>'
            + (sub ? '<span class="us-radar-tile-sub">' + esc(sub) + '</span>' : '') + '</div>';
    }

    function similarLine(row, shown) {
        var similar = row.similar;
        if (!similar) return '';
        var source = SOURCE_NAME[similar.theme_source] || '';
        // 对方也在本页时可点过去；不在本页（排名太靠后）就只写名字
        var name = shown.has(similar.theme_key)
            ? '<button type="button" class="us-radar-link" data-radar-theme="' + esc(similar.theme_key) + '">'
                + esc(similar.theme_name) + '</button>'
            : esc(similar.theme_name);
        return '<div class="us-radar-card-sub">与' + esc(source) + '「' + name + '」重合 '
            + esc(similar.shared) + ' 只（本组 ' + esc(similar.size) + ' 只，对方 ' + esc(similar.other_size) + ' 只），'
            + '基本是同一批股票</div>';
    }

    class UsMarketThemeRadarPanel {
        constructor(rootElement) {
            this.root = rootElement;
            this.host = rootElement && rootElement.querySelector('#us-market-theme-radar-host');
            this.status = rootElement && rootElement.querySelector('#us-market-theme-radar-status');
            this.tradeDate = '实时';
            this.requestId = 0;
            this.memberRequestId = 0;
            this.data = null;
            this.selected = this._load(SELECTED_KEY, '');
            this.fontSize = this._loadFont();
            this.themeRenderer = typeof StockTableRenderer === 'function' ? new StockTableRenderer(THEME_STYLE) : null;
            this.memberRenderer = typeof StockTableRenderer === 'function' ? new StockTableRenderer(MEMBER_STYLE) : null;
            this._onClick = this._handleClick.bind(this);
            if (this.root) this.root.addEventListener('click', this._onClick);
            this._paintFontControls();
            this._applyFont();
        }

        _load(key, fallback) {
            try { return localStorage.getItem(key) || fallback; } catch (_) { return fallback; }
        }

        _save(key, value) {
            try { localStorage.setItem(key, String(value)); } catch (_) { /* 存储不可用时仅本次会话生效 */ }
        }

        _loadFont() {
            var value = Number(this._load(FONT_KEY, ''));
            return Number.isInteger(value) && value >= FONT_MIN && value <= FONT_MAX ? value : FONT_DEFAULT;
        }

        _applyFont() {
            if (this.root) this.root.style.setProperty('--usm-radar-fs', this.fontSize + 'px');
            var value = this.root && this.root.querySelector('[data-radar-font-value]');
            if (value) value.textContent = this.fontSize + 'px';
        }

        _paintFontControls() {
            var slot = this.root && this.root.querySelector('#us-market-theme-radar-font');
            if (!slot) return;
            // 与热门期权的字号控件同一套外观与交互（A− / 当前字号点一下恢复默认 / A+）。
            slot.innerHTML = '<span class="us-market-hot-options-font-controls" aria-label="主线雷达字号">'
                + '<button type="button" class="us-market-hot-options-font-btn" data-radar-font="-1"'
                + ' aria-label="缩小主线雷达字号">A−</button>'
                + '<button type="button" class="us-market-hot-options-font-value" data-radar-font="0"'
                + ' data-radar-font-value aria-label="恢复主线雷达默认字号" title="恢复默认字号">'
                + this.fontSize + 'px</button>'
                + '<button type="button" class="us-market-hot-options-font-btn" data-radar-font="1"'
                + ' aria-label="放大主线雷达字号">A+</button></span>';
        }

        _changeFont(delta) {
            var next = delta === 0 ? FONT_DEFAULT : Math.max(FONT_MIN, Math.min(FONT_MAX, this.fontSize + delta));
            if (next === this.fontSize) return;
            this.fontSize = next;
            this._save(FONT_KEY, next);
            this._applyFont();
        }

        setTradeDate(tradeDate) { this.tradeDate = tradeDate || '实时'; }

        async fetchData() {
            var requestId = ++this.requestId;
            var params = new URLSearchParams({trade_date: this.tradeDate || '实时'});
            try {
                var data = await root.QP.fetchJson('/api/us_market/theme_radar?' + params.toString(), {metrics: true});
                return requestId === this.requestId ? data : null;
            } catch (error) {
                if (requestId !== this.requestId) return null;
                this._setStatus('加载失败：' + (error && error.message || error));
                if (!this.data) this._renderEmpty('主线雷达暂时不可用。');
                return null;
            }
        }

        async refresh() {
            var data = await this.fetchData();
            if (data) this.render(data);
            return data;
        }

        render(data) {
            if (!data || !this.host) return;
            this.data = data;
            var rows = data.rows || [];
            if (!rows.length) {
                this._renderEmpty('还没有板块强度数据（美东收盘后 17:05 更新）。');
                this._setStatus('暂无数据');
                return;
            }
            if (!rows.some(function (row) { return row.theme_key === this.selected; }, this)) {
                this.selected = rows[0].theme_key;
            }
            if (!this.host.querySelector('.us-radar')) {
                this.host.innerHTML = '<div class="us-radar"><div class="us-radar-summary" id="us-radar-summary"></div>'
                    + '<div class="us-radar-layout"><section class="us-radar-board" id="us-radar-board"></section>'
                    + '<section class="us-radar-detail" id="us-radar-detail"></section></div></div>';
            }
            this._paintSummary();
            this._paintBoard();
            this._setStatus(this._statusText(data));
            this._attachDebug(data);
            this._loadMembers();
        }

        _statusText(data) {
            var live = data.live || {};
            var text = '收盘数据 ' + (data.trade_date || '—') + ' · 共 ' + ((data.rows[0] || {}).theme_count || '—') + ' 个板块';
            if (live.available) {
                text += ' · 今日叠加' + (SESSION_NAME[live.market_session] || '实时') + ' ' + shortDay(live.trade_date)
                    + '（全市场中位 ' + pct(live.market_median_pct, 2) + '）';
            } else if (data.requested === '实时') {
                text += ' · 今日尚无新行情批次';
            }
            return text;
        }

        _paintSummary() {
            var box = this.root.querySelector('#us-radar-summary');
            if (!box) return;
            var rows = this.data.rows || [];
            var selected = this.selected;
            box.innerHTML = STATUS_ORDER.map(function (name) {
                var picked = rows.filter(function (row) { return row.status === name; });
                var chips = picked.length ? picked.map(function (row) {
                    return '<button type="button" class="us-radar-chip' + (row.theme_key === selected ? ' is-selected' : '')
                        + '" data-radar-theme="' + esc(row.theme_key) + '">' + esc(row.theme_name)
                        + '<em>#' + esc(row.rank_20d == null ? '—' : row.rank_20d) + '</em></button>';
                }).join('') : '<span class="us-radar-muted">暂无</span>';
                return '<div class="us-radar-sum-card" style="--radar-tone:' + esc(color(STATUS[name].tone)) + ';">'
                    + '<div class="us-radar-sum-head"><span class="us-radar-sum-name">' + esc(name) + '</span>'
                    + '<span class="us-radar-sum-count">' + picked.length + '</span></div>'
                    + '<div class="us-radar-sum-rule">' + esc(STATUS[name].rule) + '</div>'
                    + '<div class="us-radar-sum-items">' + chips + '</div></div>';
            }).join('');
        }

        _boardRows() {
            var rows = (this.data.rows || []).filter(function (row) {
                return (num(row.rank_20d) != null && num(row.rank_20d) <= TABLE_TOP) || row.theme_source === 'catalog';
            });
            var scale = Math.max.apply(null, rows.map(function (row) { return Math.abs(num(row.excess_20d) || 0); }).concat([1]));
            // 方向不是股票：data-code 留空，右键个股菜单与个股弹窗都不会接管这一行
            return rows.map(function (row) {
                return Object.assign({}, row, {code: '', trail: null, today: row.day_excess, barScale: scale});
            });
        }

        _paintBoard() {
            var board = this.root.querySelector('#us-radar-board');
            if (!board || !this.themeRenderer) return;
            var self = this;
            var rows = this._boardRows();
            THEME_STYLE.HEAD_MAP.today = rows.some(function (row) { return row.live; }) ? '今日实时' : '收盘日超额';
            var hidden = (this.data.rows || []).length - rows.length;
            board.innerHTML = '<div class="us-radar-board-title">20 日强度前 ' + TABLE_TOP + ' 与我们的方向'
                + (hidden > 0 ? '<span class="us-radar-muted">另有 ' + hidden + ' 个退潮方向见上方</span>' : '') + '</div>'
                + this.themeRenderer.buildHtml({cols: THEME_COLS, rows: rows, trade_date: this.data.trade_date},
                    this.themeRenderer.getSort(), {
                        rowAttrs: function (row) {
                            return 'data-radar-theme="' + esc(row.theme_key) + '" class="us-radar-row'
                                + (row.theme_key === self.selected ? ' is-selected' : '') + '"';
                        },
                        emptyMessage: '暂无方向',
                    });
            this.themeRenderer.bindSortEvents(board, this._paintBoard.bind(this));
        }

        _selectedRow() {
            return (this.data && this.data.rows || []).find(function (item) {
                return item.theme_key === this.selected;
            }, this);
        }

        async _loadMembers() {
            var detail = this.root.querySelector('#us-radar-detail');
            var row = this._selectedRow();
            if (!detail || !row) return;
            var requestId = ++this.memberRequestId;
            // 同一方向的定时刷新保留旧内容，新数据到了再原位替换，避免每 30 秒闪一次"加载中"
            if (this._detailKey !== row.theme_key) {
                detail.innerHTML = this._detailCard(row, '<div class="us-market-empty">成员加载中…</div>');
                this._detailKey = row.theme_key;
            }
            var params = new URLSearchParams({theme_key: row.theme_key, trade_date: this.tradeDate || '实时'});
            try {
                var data = await root.QP.fetchJson('/api/us_market/theme_radar/members?' + params.toString());
                if (requestId !== this.memberRequestId) return;
                this._paintMembers(detail, row, data);
            } catch (error) {
                if (requestId !== this.memberRequestId) return;
                detail.innerHTML = this._detailCard(row, '<div class="us-market-empty">成员加载失败：'
                    + esc(error && error.message || error) + '</div>');
            }
        }

        _detailCard(row, membersHtml) {
            var tone = row.status && STATUS[row.status] ? color(STATUS[row.status].tone) : color('GREY_8');
            var live = row.live;
            var todayTile = live
                ? tile('今日实时', pct(live.avg_pct, 2), live.up + '/' + live.n + ' 只上涨', signColor(live.avg_pct))
                : tile('收盘日超额', pct(row.day_excess), '跑赢 2% 的成员 ' + Math.round((num(row.breadth) || 0) * 100) + '%',
                    signColor(row.day_excess));
            var why = reasonItems(row).map(function (item) {
                return '<li><span class="us-radar-why-key">' + esc(item.key) + '</span><span>' + esc(item.text) + '</span></li>';
            }).join('');
            return '<article class="us-radar-card" style="--radar-tone:' + esc(tone) + ';">'
                + '<header class="us-radar-card-head"><div class="us-radar-card-title"><strong>' + esc(row.theme_name)
                + '</strong>' + statusChip(row.status) + '<span class="us-radar-source">'
                + esc(SOURCE_NAME[row.theme_source] || '') + ' · ' + esc(row.member_count) + ' 只</span></div>'
                + similarLine(row, new Set((this.data.rows || []).map(function (item) { return item.theme_key; })))
                + '</header>'
                + '<div class="us-radar-tiles">'
                + tile('20日强度', pct(row.excess_20d), '第 ' + (row.rank_20d == null ? '—' : row.rank_20d) + ' 名 / '
                    + (row.theme_count || '—'), signColor(row.excess_20d))
                + tile('10日强度', pct(row.excess_10d), '第 ' + (row.rank_10d == null ? '—' : row.rank_10d) + ' 名',
                    signColor(row.excess_10d))
                + tile('5日强度', pct(row.excess_5d), '近 10 日共振 ' + (row.resonance_days_10 || 0) + ' 天',
                    signColor(row.excess_5d))
                + todayTile + '</div>'
                + '<section class="us-radar-section"><div class="us-radar-section-title">'
                + (row.status ? '为什么是「' + esc(row.status) + '」' : '为什么没有状态') + '</div>'
                + '<ul class="us-radar-why">' + why + '</ul>'
                + (row.status ? '<div class="us-radar-rule">判定口径：' + esc(row.status) + ' = '
                    + esc(STATUS[row.status].rule) + '</div>' : '') + '</section>'
                + '<section class="us-radar-section"><div class="us-radar-section-title">近 10 日 20 日排名'
                + '<span class="us-radar-muted">实心点 = 共振日，浅红底 = 前 5 名</span></div>'
                + '<div class="us-radar-trend">' + rankSpark(row.history, {width: 560, height: 120, pad: 14, labels: true})
                + '</div></section>'
                + '<section class="us-radar-section">' + membersHtml + '</section></article>';
        }

        _paintMembers(detail, row, data) {
            if (!this.memberRenderer) return;
            var leaders = new Set((row.leaders || []).map(function (item) { return item.ticker; }));
            var rows = (data && data.rows || []).map(function (item) {
                return Object.assign({}, item, {isLeader: leaders.has(item.ticker)});
            });
            var paint = function () {
                var host = detail.querySelector('#us-radar-members');
                if (!host) return;
                host.innerHTML = this.memberRenderer.buildHtml({cols: data.live ? MEMBER_COLS
                    : MEMBER_COLS.filter(function (col) { return col !== 'live_pct'; }), rows: rows,
                trade_date: data.trade_date}, this.memberRenderer.getSort(), {emptyMessage: '暂无成员'});
                this.memberRenderer.bindSortEvents(host, paint);
            }.bind(this);
            detail.innerHTML = this._detailCard(row, '<div class="us-radar-section-title">成员 ' + rows.length + ' 只'
                + '<span class="us-radar-muted">20 日均额 ≥5000 万美元 · 按近 5 日涨幅排序</span></div>'
                + '<div id="us-radar-members"></div>');
            paint();
        }

        _attachDebug(data) {
            var icon = this.root && this.root.querySelector('#us-market-theme-radar-debug');
            if (!icon || !root.DebugPopover || typeof root.DebugPopover.iconHtml !== 'function'
                    || typeof root.DebugPopover.attach !== 'function') return;
            icon.innerHTML = root.DebugPopover.iconHtml({delayS: null});
            var live = data.live || {};
            root.DebugPopover.attach(this.root, {
                trade_date: data.trade_date || '—',
                refresh_time: live.available ? '实时批次 ' + live.observed_at : '收盘表 ' + (data.trade_date || '—'),
                refresh_source: 'poll', req_status: 200,
                payload_kb: Math.round(JSON.stringify(data).length / 102.4) / 10,
                row_count: (data.rows || []).length,
            });
        }

        _handleClick(event) {
            var font = event.target.closest('[data-radar-font]');
            if (font && this.root.contains(font)) {
                this._changeFont(Number(font.getAttribute('data-radar-font')));
                return;
            }
            var row = event.target.closest('[data-radar-theme]');
            if (!row || !this.root.contains(row) || event.target.closest('th')) return;
            this.select(row.getAttribute('data-radar-theme'));
        }

        select(key) {
            if (!key || key === this.selected || !this.data) return;
            if (!(this.data.rows || []).some(function (item) { return item.theme_key === key; })) return;
            this.selected = key;
            this._save(SELECTED_KEY, key);
            this.root.querySelectorAll('[data-radar-theme]').forEach(function (item) {
                if (item.classList.contains('us-radar-link')) return;
                item.classList.toggle('is-selected', item.getAttribute('data-radar-theme') === key);
            });
            this._loadMembers();
        }

        _setStatus(text) { if (this.status) this.status.textContent = text || ''; }

        _renderEmpty(message) {
            if (this.host) this.host.innerHTML = '<div class="us-market-empty">' + esc(message) + '</div>';
        }

        destroy() {
            if (this.root) this.root.removeEventListener('click', this._onClick);
            if (this.themeRenderer) this.themeRenderer.destroy();
            if (this.memberRenderer) this.memberRenderer.destroy();
        }
    }

    root.UsMarketThemeRadarPanel = UsMarketThemeRadarPanel;
}(window));
