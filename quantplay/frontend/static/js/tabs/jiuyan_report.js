/** 韭研定稿的阅读交互，只绑定本次报告根节点；不执行归档内脚本。 */
window.JiuyanReport = (() => {
    const defaults = {pct_chg: 'desc', offset_10d: 'desc'};
    const REPORT_INFO_KEY = 'premarket-report-info';

    function infoText(node) {
        return node ? String(node.textContent || '').replace(/\s+/g, ' ').trim() : '';
    }

    function infoNode(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    /** 统计卡读成数字表；顺手把“样本作者”改成不含歧义的“本期实际作者”。 */
    function readFigures(stats) {
        const figures = {};
        stats.querySelectorAll('.stat').forEach(stat => {
            const label = stat.querySelector('span');
            const value = stat.querySelector('b');
            if (!label || !value) return;
            const number = String(value.textContent || '').replace(/[^\d.]/g, '');
            const key = label.textContent.trim();
            if (number) figures[key] = number;
            if (key === '样本作者') {
                label.textContent = '本期实际作者';
                figures['本期实际作者'] = number;
            }
        });
        return figures;
    }

    function infoRow(key, parts) {
        const row = infoNode('div', 'qp-help-item');
        row.appendChild(infoNode('span', 'qp-help-key', key));
        const desc = infoNode('span', 'qp-help-desc');
        (Array.isArray(parts) ? parts : [parts]).forEach(part => {
            if (part == null || part === '') return;
            desc.appendChild(typeof part === 'string' ? document.createTextNode(part) : part);
        });
        row.appendChild(desc);
        return row;
    }

    /**
     * 报告 Info 的结构化内容：数字条 + 键值口径表 + 边界脚注。
     * 数字全部从正文统计卡与说明节点实读，缺项自动省略，不在这里写死本期数值；
     * 行情状态条用活节点引用，浮层每次打开克隆到的都是最新状态。
     */
    /** 从搬移过来的 metadata 里读"统计口径与数据范围"的三段正文。 */
    function readMethodology(metadata) {
        const details = Array.from(metadata.querySelectorAll('details.method'));
        const target = details.find(node => {
            const summary = node.querySelector('summary');
            const text = infoText(summary);
            return text.indexOf('统计口径') === 0 || text === '统计口径与数据范围';
        });
        if (!target) return [];
        return Array.from(target.querySelectorAll('p'))
            .map(node => infoText(node))
            .filter(Boolean);
    }

    function buildReportInfo(root, metadata, stats, options) {
        const unified = root.dataset.pmv2SourceKind === 'research_bundle';
        const figures = readFigures(stats);
        const retrospective = !!(options && options.retrospective);
        const approveMatch = infoText(metadata).match(/人工认可的\s*(\d+)\s*位作者/);
        const rangeMatch = infoText(metadata.querySelector('.market-note')).match(/文章范围：(.+?)·/);
        const generatedMatch = infoText(metadata.querySelector('.pmv2-notice'))
            .match(/实际生成时间\s*([^）]+)/);
        const status = metadata.querySelector('.pmv2-quote-status');
        const coverage = Array.from(metadata.querySelectorAll('.pmv2-coverage li')).map(item => ({
            name: infoText(item.querySelector('b')),
            included: item.getAttribute('data-in-bundle') === '1',
            status: infoText(item.querySelector('span')),
        })).filter(item => item.name);
        const row = root.querySelector('tr[data-market-trade-date]');
        const marketDay = row ? String(row.getAttribute('data-market-trade-date') || '') : '';
        const articles = figures['已分析文章'];
        const authors = figures['本期实际作者'];
        const approved = approveMatch ? approveMatch[1] : '';

        const info = infoNode('div', 'pmv2-report-info');
        info.appendChild(infoNode('div', 'qp-help-title', '报告信息与来源口径'));
        info.appendChild(infoNode('p', 'qp-help-intro',
            unified ? '把认可作者的文章统一读一遍，整理成这份盘前纪要。'
            : '在韭研题材纪要的基础上，补了具体催化、重点方向和当日行情。'));

        const tiles = [
            [articles, '篇文章'],
            [authors, '位实际作者'],
            [approved, '位准入作者池'],
            [coverage.length ? (unified ? coverage.filter(item => item.included).length + '/' + coverage.length : String(coverage.length)) : '',
                unified ? '来源已纳入' : '篇旧版核对'],
        ].filter(tile => tile[0]);
        if (tiles.length) {
            const bar = infoNode('div', 'qp-help-figures');
            tiles.forEach(tile => {
                const cell = infoNode('div', 'qp-help-figure');
                cell.appendChild(infoNode('b', '', tile[0]));
                cell.appendChild(infoNode('span', '', tile[1]));
                bar.appendChild(cell);
            });
            info.appendChild(bar);
        }

        const list = infoNode('div', 'qp-help-list');
        list.appendChild(infoRow('文章范围', unified
            ? (rangeMatch ? rangeMatch[1].trim() + '；' : '') + '只算截止前的文章，同一篇只算一次。'
            : rangeMatch
            ? `${rangeMatch[1].trim()}；这段时间的新文章都算，同一篇只算一次。`
            : '这段时间的新文章都算，同一篇只算一次。'));
        list.appendChild(infoRow('作者口径', `认可的作者 ${approved || '—'} 位，这期真正发了文章的 ${authors || '—'} 位。`));
        let sourceLine;
        if (unified) {
            sourceLine = coverage.length ? coverage.map(item => item.name + '：' + item.status).join('；')
                : '本期没有可核对的来源覆盖记录。';
        } else if (!coverage.length) {
            sourceLine = '本期没有旧版四来源的冻结回执，不做逐篇比对。';
        } else {
            const covered = coverage.filter(item => item.included).length;
            const names = coverage.map(item => item.name).join('、');
            sourceLine = `${names} 各 1 篇；` + (covered === coverage.length
                ? `这 ${coverage.length} 篇都已包含在上面 ${articles || ''} 篇里，不是额外叠加。`
                : `其中 ${covered} 篇已纳入本稿，${coverage.length - covered} 篇未纳入。`);
        }
        list.appendChild(infoRow(unified ? '来源覆盖' : '旧版四篇核对', sourceLine));
        list.appendChild(infoRow('题材与个股',
            `归并 ${figures['归并题材'] || '—'} 个题材、${figures['相关 A 股'] || '—'} 只 A 股；`
            + '股票名都对过当天的 A 股名单。'));
        list.appendChild(infoRow('行情列口径', marketDay
            ? `昨涨幅、昨十日偏离是 ${marketDay} 收盘的，今开、今涨是当天实时的。`
            : '昨涨幅、昨十日偏离是上一交易日收盘的，今开、今涨是当天实时的。'));
        // 报价状态条是活节点：放进来之后仍会被报价模块就地更新，浮层每次打开都读最新值。
        if (status) list.appendChild(infoRow('行情刷新', status));
        // 正常盘前稿与历史重编排必须分开表述：不能把当日稿件标成历史回放。
        const stamp = generatedMatch ? generatedMatch[1].trim() : '';
        list.appendChild(infoRow('生成信息', retrospective
            ? ((stamp ? `基于冻结资料重新编排，实际生成时间 ${stamp}；`
                      : '基于冻结资料重新编排；')
               + '不是当天盘前发的版本，只用于事后回看。')
            : (stamp ? `当日盘前编排，实际生成时间 ${stamp}。`
                     : '当日盘前编排。')));
        const methodology = readMethodology(metadata);
        if (methodology.length) {
            const section = infoNode('div', 'qp-help-item');
            section.appendChild(infoNode('span', 'qp-help-key', '统计口径'));
            const desc = infoNode('span', 'qp-help-desc');
            methodology.forEach((line, index) => {
                if (index) desc.appendChild(document.createElement('br'));
                desc.appendChild(document.createTextNode(line));
            });
            section.appendChild(desc);
            list.appendChild(section);
        }
        info.appendChild(list);
        info.appendChild(infoNode('p', 'qp-help-note', '截止后才到的文章不会补进这一期。'));
        return info;
    }

    function compactPremarket(root) {
        if (!root.classList.contains('pmv2') || !window.HelpPopover) return;
        const title = root.querySelector('h1');
        const stats = root.querySelector('.stats');
        if (!title || !stats) return;
        // 阅读时整理旧归档，保留冻结原稿；说明移出文档流，报价节点仍接受实时更新。
        const metadata = document.createElement('div');
        metadata.hidden = true;
        metadata.className = 'pmv2-report-metadata';
        const notes = root.querySelectorAll('.page-head .scope, .pmv2-notice, .pmv2-coverage, .pmv2-quote-status, main > .market-note, main > .scope');
        notes.forEach(node => metadata.appendChild(node));
        // 只搬"统计口径与数据范围"这一个 details.method：
        // 公司风险、股票明细、待归属片段都必须留在正文里。
        Array.from(root.querySelectorAll('details.method')).forEach(node => {
            const summary = infoText(node.querySelector('summary'));
            if (summary.indexOf('统计口径') === 0 || summary === '统计口径与数据范围') {
                metadata.appendChild(node);
            }
        });
        const coverageTitle = metadata.querySelector('.pmv2-coverage-head b');
        if (coverageTitle) coverageTitle.textContent = '旧版四位固定作者的文章核对（不是全部作者名单）';
        const coverageNote = metadata.querySelector('.pmv2-coverage-note');
        if (coverageNote) coverageNote.textContent += ' 这里只核对旧版四篇文章是否已在本稿中；未纳入的文章不会自动补入新版正文。';
        const info = buildReportInfo(root, metadata, stats, {
            retrospective: root.getAttribute('data-pmv2-retrospective') === '1',
        });
        metadata.appendChild(info);
        root.appendChild(metadata);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'qp-help-toggle';
        button.textContent = 'i';
        button.setAttribute('data-qp-help', REPORT_INFO_KEY);
        button.setAttribute('data-qp-help-width', '600');
        button.setAttribute('aria-label', '报告信息与来源口径');
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('keydown', event => {
            if (event.key === 'Escape') window.HelpPopover.close();
        });
        title.appendChild(button);
        // 节点通道：结构化内容已用 textContent 写好，公共浮层只做克隆，外部数据不经过 innerHTML。
        window.HelpPopover.bind(root, {nodesByKey: {[REPORT_INFO_KEY]: info}});
        // 页脚不再暴露内部代号“来源 B …”，直接写清底稿是哪一份报告。
        const foot = root.querySelector('footer .pmv2-foot');
        if (foot) {
            foot.textContent = foot.textContent.replace(
                /来源 B\s*([^\s·]+)/, '底稿：韭研公社题材纪要（$1）');
        }
        const paragraph = root.querySelector('.conclusion > p');
        if (paragraph) {
            // 只拆原文的句子与明确的总览枚举，不重新生成投资判断或按逗号乱切因果。
            const sentences = paragraph.textContent.trim().match(/[^。；\n]+[。；]?/g) || [];
            const points = sentences.flatMap(sentence => {
                const overview = sentence.match(/^本次样本聚焦(.+?)等方向。?$/);
                return overview ? overview[1].split(/、|，以及/).map(item => item.trim()) : [sentence.trim()];
            }).filter(Boolean);
            if (points.length) {
                const list = document.createElement('ol');
                list.className = 'pmv2-conclusion-points';
                points.forEach(point => {
                    const item = document.createElement('li');
                    item.textContent = point;
                    list.appendChild(item);
                });
                paragraph.replaceWith(list);
            }
        }
    }
    /**
     * 核心结论「情绪参考」的个股在归档里只是纯文本（个股名＋括号里的走势理由），
     * 2026-09-15 用户要求它跟正文表格里的个股一样能点开行情弹窗。
     * 归档只读，这里按名字接到本页已有的同名行情入口上（同一份报告里股票名唯一）；
     * 名字对不上就保持原文，不凭猜测编代码。
     */
    function linkMoodRefs(root) {
        const known = new Map();
        root.querySelectorAll('.jy-stock-chart[data-chart-code]').forEach(stock => {
            const name = stock.dataset.chartName || (stock.textContent || '').trim();
            if (name && !known.has(name)) {
                known.set(name, {
                    code: stock.dataset.chartCode,
                    name: name,
                    date: stock.dataset.chartDate || '',
                });
            }
        });
        if (!known.size) return;
        root.querySelectorAll('.pmv2-mood-stock').forEach(node => {
            if (node.querySelector('.jy-stock-chart')) return;
            const text = (node.textContent || '').trim();
            const stock = known.get(text.split(/[（(]/)[0].trim());
            if (!stock) return;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'stock-name jy-stock-chart';
            button.textContent = stock.name;
            button.dataset.chartCode = stock.code;
            button.dataset.chartName = stock.name;
            if (stock.date) button.dataset.chartDate = stock.date;
            button.title = `查看${stock.name}的日K与分时`;
            button.setAttribute('aria-label', button.title);
            node.textContent = '';
            node.appendChild(button);
            node.appendChild(document.createTextNode(text.slice(stock.name.length)));
        });
    }
    function numeric(row, key) {
        const raw = row.getAttribute(`data-sort-${key}`);
        const value = raw === null || raw === '' ? NaN : Number(raw);
        return Number.isFinite(value) ? value : null;
    }
    function sort(root, group, key, order) {
        root.querySelectorAll('table[data-sort-group]').forEach(table => {
            if (table.dataset.sortGroup !== group || !table.tBodies[0]) return;
            const body = table.tBodies[0];
            Array.from(body.rows).sort((a, b) => {
                const original = Number(a.dataset.defaultOrder) - Number(b.dataset.defaultOrder);
                if (!order) return original;
                const av = numeric(a, key), bv = numeric(b, key);
                if (av === null || bv === null) return av === bv ? original : av === null ? 1 : -1;
                return (av - bv) * (order === 'asc' ? 1 : -1) || original;
            }).forEach(row => body.appendChild(row));
            table.querySelectorAll('th[data-sort-key]').forEach(th => {
                const active = th.dataset.sortKey === key && !!order;
                th.setAttribute('aria-sort', active ? (order === 'asc' ? 'ascending' : 'descending') : 'none');
                th.querySelector('button').setAttribute('aria-pressed', String(active));
                th.querySelector('.sort-arrow').textContent = active ? (order === 'asc' ? '↑' : '↓') : '↕';
            });
        });
    }
    function init(root, identity) {
        if (!root || root.dataset.jyBound) return;
        root.dataset.jyBound = 'true';
        // 兼容已归档的新版：卡片前缀按当前阅读顺序编号，不改原热度数据和说明。
        if (root.classList.contains('pmv2')) {
            root.querySelectorAll('article.card').forEach((card, index) => {
                const badge = card.querySelector('.card-title > .rank');
                if (badge) {
                    badge.textContent = String(index + 1);
                    badge.classList.toggle('hot', index < 3);
                }
                card.dataset.displayRank = String(index + 1);
            });
        }
        compactPremarket(root);
        linkMoodRefs(root);
        // 归档保留研究成稿；阅读时为展示样式追加修订号，避开旧版永久缓存。
        root.getRootNode().querySelectorAll('link[rel="stylesheet"]').forEach(link => {
            const url = new URL(link.getAttribute('href'), document.baseURI);
            if (url.origin === location.origin && url.pathname === '/static/css/jiuyan_compact.css') {
                url.searchParams.set('rev', 'jiuyan-stock-name-1');
                link.href = url.href;
            }
            if (url.origin === location.origin && url.pathname === '/static/css/premarket_v2.css') {
                // 归档只带成稿时的内容指纹，样式改动后必须换 rev 才能让旧归档重新取新样式。
                url.searchParams.set('rev', 'pmv2-info-3');
                link.href = url.href;
            }
        });
        if (root.classList.contains('pmv2') && !root.getRootNode().querySelector('style[data-jy-help]')) {
            const helpStyle = document.createElement('link');
            helpStyle.rel = 'stylesheet';
            helpStyle.href = '/static/css/help_toggle.css?rev=help-figures-1';
            root.getRootNode().appendChild(helpStyle);
        }
        // 股票名称复用全站板块色，覆盖报告内原有的统一链接色。
        if (window.QP_SU && window.QP_SU.nameColor) {
            root.querySelectorAll('.jy-stock-chart[data-chart-code]').forEach(stock => {
                stock.style.color = window.QP_SU.nameColor(stock.dataset.chartCode);
            });
        }
        const storageKey = `jiuyanSort:v1:${identity}`;
        let states = {};
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
            Object.entries(saved || {}).forEach(([group, state]) => {
                // 旧版单独排名列并入十日偏离，升序名次对应降序偏离。
                if (state && state.key === 'rank_10d') {
                    state = {key: 'offset_10d', order: state.order === 'asc' ? 'desc' : state.order === 'desc' ? 'asc' : null};
                }
                if (state && Object.hasOwn(defaults, state.key) && [null, 'asc', 'desc'].includes(state.order)) {
                    states[group] = state;
                    sort(root, group, state.key, state.order);
                }
            });
        } catch (_) { /* 无痕或旧配置损坏时使用默认热度顺序。 */ }
        const search = root.querySelector('#source-search');
        function filterSources() {
            const query = (search.value || '').trim().toLowerCase();
            let count = 0;
            root.querySelectorAll('.source-row').forEach(row => {
                row.hidden = !(row.dataset.search || '').includes(query);
                if (!row.hidden) count++;
            });
            root.querySelector('#source-count').textContent = `${count} 篇`;
            root.querySelector('#no-results').hidden = count > 0;
        }
        if (search) search.addEventListener('input', filterSources);
        root.addEventListener('click', event => {
            const inner = event.target.closest ? event.target : event.target.parentElement;
            if (!inner) return;
            const stock = inner.closest('.jy-stock-chart');
            if (stock) {
                event.preventDefault();
                if (window.StockMarketPopup) window.StockMarketPopup.open({
                    code: stock.dataset.chartCode, name: stock.dataset.chartName,
                    market: 'A', anchoredDate: stock.dataset.chartDate, relativeTradeDays: 0,
                    // 归档正文位于 Shadow DOM，必须显式传点击锚点，公共弹窗才能
                    // 从当前题材表收集同表股票，而不是退化为无左栏的单股弹窗。
                    anchor: stock,
                });
                return;
            }
            const th = inner.closest('th[data-sort-key]');
            if (th) {
                const table = th.closest('table[data-sort-group]');
                if (!table) return;
                const group = table.dataset.sortGroup, key = th.dataset.sortKey;
                const first = defaults[key], previous = states[group];
                if (!first) return;
                const order = previous && previous.key === key
                    ? previous.order === first ? (first === 'asc' ? 'desc' : 'asc')
                        : previous.order ? null : first
                    : first;
                states[group] = {key, order};
                sort(root, group, key, order);
                try { localStorage.setItem(storageKey, JSON.stringify(states)); } catch (_) { /* 存储不可用不影响排序。 */ }
                return;
            }
            const link = inner.closest('a[href^="#"]');
            if (!link) return;
            event.preventDefault();
            let id;
            try { id = decodeURIComponent(link.getAttribute('href').slice(1)); } catch (_) { return; }
            const target = root.getRootNode().getElementById(id);
            if (!target || !root.contains(target)) return;
            if (target.classList.contains('source-row') && search) {
                search.value = '';
                filterSources();
            }
            for (let node = target; node && node !== root; node = node.parentElement) {
                if (node.tagName === 'DETAILS') node.open = true;
            }
            target.scrollIntoView({block: 'start'});
        });
    }
    return {init};
})();
