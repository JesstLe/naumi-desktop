"""Fixed offline adapter. No browser, messaging, HTTP, pip or user Python paths."""
import csv, hashlib, io, json, os, sys, zipfile
from pathlib import Path
from types import SimpleNamespace
from datetime import datetime, date
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'shipping'))
sys.path.insert(0, str(ROOT / 'scm'))
sys.stdout.reconfigure(encoding='utf-8'); sys.stderr.reconfigure(encoding='utf-8')

def safe_xlsx(file):
    if Path(file).suffix.lower() != '.xlsx': return
    with zipfile.ZipFile(file) as z:
        if sum(f.file_size for f in z.infolist()) > 64*1024*1024: raise ValueError('XLSX_EXPANDED_TOO_LARGE')
        for f in z.infolist():
            if f.file_size > 32*1024*1024 or '..' in Path(f.filename).parts: raise ValueError('XLSX_ENTRY_INVALID')
            if 'vbaProject' in f.filename: raise ValueError('XLSX_MACRO_DENIED')
            if f.filename.endswith('.xml'):
                b=z.read(f)
                if b'<!DOCTYPE' in b.upper() or b'<!ENTITY' in b.upper(): raise ValueError('XLSX_ENTITY_DENIED')

def table(file, sheet=None, header_row=1):
    safe_xlsx(file); suffix=Path(file).suffix.lower(); meta=[]
    if suffix=='.xlsx':
        import openpyxl
        book=openpyxl.load_workbook(file, read_only=True, data_only=False, keep_links=False)
        try:
            names=[s.title for s in book if s.sheet_state=='visible']
            if sheet is None and len(names)!=1: return {'requiresSheet':True,'sheets':names,'rows':[]}
            ws=book[sheet or names[0]]; grid=[]
            for row in ws.iter_rows():
                grid.append([c.value.isoformat(sep=' ') if isinstance(c.value,datetime) else c.value.isoformat() if isinstance(c.value,date) else c.value for c in row])
                meta.append([{'type':c.data_type,'cell':c.coordinate,'numberFormat':c.number_format} for c in row])
            selected=ws.title
        finally: book.close()
    elif suffix=='.json':
        data=json.loads(Path(file).read_text(encoding='utf-8-sig'))
        rows=data if isinstance(data,list) else data.get('rows',data.get('orders',data.get('items')))
        if not isinstance(rows,list) or any(not isinstance(r,dict) for r in rows): raise ValueError('TABLE_ROWS_REQUIRED')
        headers=list(dict.fromkeys(k for r in rows for k in r));grid=[headers]+[[r.get(k) for k in headers] for r in rows];selected=None
    elif suffix in ('.csv','.tsv'):
        raw=Path(file).read_bytes()
        try: text=raw.decode('utf-8-sig')
        except UnicodeDecodeError: text=raw.decode('gb18030')
        delimiter='\t' if suffix=='.tsv' else ','
        grid=list(csv.reader(io.StringIO(text),delimiter=delimiter));selected=None
    else: raise ValueError('TABLE_FORMAT_UNSUPPORTED')
    if len(grid)>100001: raise ValueError('TABLE_TOO_MANY_ROWS')
    if not grid or header_row<1 or header_row>len(grid): raise ValueError('TABLE_HEADER_REQUIRED')
    headers=[str(x or '').strip() for x in grid[header_row-1]]
    if any(not x for x in headers) or len(headers)!=len(set(headers)): raise ValueError('TABLE_HEADERS_EMPTY_OR_DUPLICATE')
    out=[]; types=[]
    for n,row in enumerate(grid[header_row:],header_row+1):
        if not any(v is not None and str(v)!='' for v in row): continue
        out.append({k:row[i] if i<len(row) else None for i,k in enumerate(headers)})
        types.append({k:(meta[n-1][i] if meta else {'type':'n' if isinstance(row[i],(int,float)) and not isinstance(row[i],bool) else 'text','cell':str(n)+':'+str(i+1)}) for i,k in enumerate(headers) if i<len(row)})
    return {'headers':headers,'rows':out,'types':types,'sheet':selected,'rowCount':len(out),'networkRequests':0}

def execute(action,p):
    file=p.get('file'); options=p.get('options') or {}
    if file: safe_xlsx(file)
    if action=='table': return table(file,options.get('sheet'),options.get('headerRow',1))
    if action=='shipping_inspect':
        from import_orders import inspect_export
        return inspect_export(file,options.get('columns'),options.get('sheet'),options.get('headerRow'))
    if action=='shipping_run':
        from import_orders import load_export
        from classify import validate_rules,parse_time,classify_orders
        from ledger import persist_report
        rules=options.get('rules');validate_rules(rules)
        if rules.get('team_rules_confirmed') is not True: raise ValueError('SHIPPING_RULE_CONFIRMATION_REQUIRED')
        owners=options.get('owners',[])
        for r in owners:
            if not isinstance(r,dict) or not r.get('负责人') or set(r)-{'平台','店铺','标签','问题类型','负责人'}: raise ValueError('SHIPPING_OWNER_MAPPING_INVALID')
            for k in ('平台','店铺','标签','问题类型'): r.setdefault(k,'')
        if not options.get('scope'): raise ValueError('SHIPPING_SCOPE_REQUIRED')
        as_of=parse_time(options['asOf']);snapshot=parse_time(options['snapshotAt'])
        if snapshot>as_of: raise ValueError('SNAPSHOT_AFTER_OBSERVATION')
        rows,source=load_export(file,options.get('columns'),options.get('sheet'),options.get('headerRow'),options.get('platform'))
        source['sha256']=hashlib.sha256(Path(file).read_bytes()).hexdigest();source['coverage']='仅限本次明确导出范围'
        metadata={'as_of':as_of.isoformat(),'snapshot_at':snapshot.isoformat(),'scope':options['scope'],'batch':options.get('batch',options['scope']),'demo':options.get('demo',False),'team_rules_confirmed':True,'mode':'report_only','effective_rules':rules}
        signature={'source':source['sha256'],'options':options,'metadata':metadata}
        cases=classify_orders(rows,rules,owners,as_of,snapshot)
        report,paths,reused=persist_report(Path(p['out']),cases,source,metadata,signature)
        return {'status':'report_ready','report':report,'paths':paths,'reused_run':reused,'messages_sent':0}
    if action=='shipping_status':
        from ledger import ledger_status
        return ledger_status(p['out'])
    if action.startswith('scm_'):
        import bundle
        # Host already confines output to the private account root; no developer Git executable is required.
        out=Path(p["out"])
        if out.is_symlink(): raise ValueError("OUTPUT_SYMLINK")
        bundle.private_output=lambda _value: out.resolve()
        command=action[4:]
        args=SimpleNamespace(command=command,input=file,out=p['out'],account=options.get('account',''),sheet=[options['sheet']] if options.get('sheet') else None,header_row=options.get('headerRow'),expected_revision=options.get('expectedRevision'),record=options.get('recordId'),field=options.get('field'),value=str(options.get('value','')),evidence=options.get('evidence',''))
        result=bundle.run(args);state=bundle.load(Path(p['out']))
        return {**result,'state':state,'paths':{'checkpoint':str(Path(p['out'])/'checkpoint.json'),'markdown':str(Path(p['out'])/'preview.md')},'platformWrites':0}
    raise ValueError('OPERATIONS_ACTION_UNKNOWN')

if __name__=='__main__':
    try:
        request=json.loads(sys.stdin.buffer.read(16*1024*1024).decode('utf-8'))
        print(json.dumps(execute(sys.argv[1],request),ensure_ascii=False,default=str))
    except Exception as e:
        code='OPERATIONS_INPUT_INVALID'
        if type(e).__name__=='Conflict': code='OPERATIONS_REVISION_CONFLICT'
        print(json.dumps({'error':{'code':code,'message':str(e)}},ensure_ascii=False));sys.exit(2)
