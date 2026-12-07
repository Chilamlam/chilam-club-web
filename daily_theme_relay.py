from theme_relay_data import refresh

if __name__ == "__main__":
    pool, archive = refresh()
    print(f"题材接力 {pool['date']}：涨停池 {len(pool['stocks'])} 只，行情异常 {len(archive['errors'])} 项，"
          f"已核实停牌暂不计算 {len(archive.get('calculation_exclusions', []))} 只")
    for error in archive['errors']:
        print('行情异常：' + error)
    for item in archive.get('calculation_exclusions', []):
        print(f"计算范围：{item['symbol']} · {','.join(item['dates'])} · {item['reason']}")
    raise SystemExit(1 if archive['errors'] else 0)
