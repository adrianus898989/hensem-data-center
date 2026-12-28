-- Preserve the live India/Pakistan dictionaries byte for byte. Brazil-only exact
-- aliases sit after operator overrides. Never rewrite orders, rates or tickets.
-- A fresh install already has these names in admin-live-provider-aliases.sql.
begin;
set local lock_timeout='2s';
set local statement_timeout='10s';
do $br_update$
declare
  fn regprocedure;
  src text;
  expected text;
begin

  fn := 'private.dashboard_admin_live_provider_alias(text,text)'::regprocedure;
  select prosrc into strict src from pg_proc
    where oid=fn and proowner='postgres'::regrole and not prosecdef and provolatile='i'
      and proconfig=array['search_path=""'] and proacl::text='{postgres=X/postgres}';
  expected := '64e410bd343580b487d6561b1c04bb38';
  if md5(src)=expected or md5(src)='c45ff0aedb4591776ab0e85affc2bd7c' then
    null;
  elsif md5(src)='ca07fc2391c184d626fef181faf08775' then
    execute replace(replace(pg_get_functiondef(fn),
      $needle$"巴基斯坦"}$countries$$needle$, $needle$"巴基斯坦","巴西":"巴西","BR":"巴西","胖虎巴西":"巴西","BR_PANGHU":"巴西"}$countries$$needle$),
      $fragment$"巴西":{$fragment$,
      $fragment$"巴西":{"bestpay":"BestPay","bestpay(brl)":"BestPay","bestpaybrl":"BestPay","bestpaybrl-pix":"BestPay","cbpay":"CBPay","cbpaybrl-pix":"CBPay","cbpay巴西":"CBPay","dp-bestpay":"BestPay","dp-cbpay":"CBPay","dp-friendspay":"FriendsPay","dp-gdppay":"GDP支付","dp-goldenpay":"GoldenPay","dp-hipay":"HiPay","dp-hypay":"HyPay","dp-kppay":"KPPay","dp-lionpay":"LionPay","dp-lumopay":"LumoPay","dp-paygrid":"PayGrid","dp-pcpay":"PcPay","dp-qqpay":"QQPay","dp-seaspay":"SeasPay","dp-txpay":"TxPay","dp-univepay":"UnivePay","dp-winpay":"WinPay","dp-yopay":"YoPay","friendspay":"FriendsPay","gdp":"GDP支付","gdppay":"GDP支付","gdppaybrl":"GDP支付","gdppaybrl-pix":"GDP支付","gdp支付":"GDP支付","goldenpay":"GoldenPay","goldenpaybrl-pix":"GoldenPay","hipay":"HiPay","hypay":"HyPay","kppay":"KPPay","kppaybrl-pix":"KPPay","lionpay":"LionPay","lumopay":"LumoPay","paygrid":"PayGrid","paygridbrl-pix":"PayGrid","pcpay":"PcPay","pix 9":"TransafePay","pix23":"VPS","pix24":"DyPay","pix25":"MegiPay","qqpay":"QQPay","qqpay(brl)":"QQPay","qqpay(brl)(二)":"QQPay","qqpaybrl":"QQPay","qqpaybrl-pix":"QQPay","rxpay":"RXPay","rxpaybrl-pix":"RXPay","seaspay":"SeasPay","seaspaybrl-pix":"SeasPay","txpay":"TxPay","univepay":"UnivePay","univepay(brl)":"UnivePay","univepaybrl":"UnivePay","univepaybrl-pix":"UnivePay","vmixpay":"VmixPay","vmixpaybrl-pix":"VmixPay","vpspaybrl":"VPS","vpspaybrl-pix":"VPS","wd-bestpay":"BestPay","wd-cbpay":"CBPay","wd-friendspay":"FriendsPay","wd-gdppay":"GDP支付","wd-goldenpay":"GoldenPay","wd-hipay":"HiPay","wd-hypay":"HyPay","wd-kppay":"KPPay","wd-lionpay":"LionPay","wd-lumopay":"LumoPay","wd-paygrid":"PayGrid","wd-pcpay":"PcPay","wd-qqpay":"QQPay","wd-seaspay":"SeasPay","wd-txpay":"TxPay","wd-univepay":"UnivePay","wd-winpay":"WinPay","wd-yopay":"YoPay","winpay":"WinPay","yopay":"YoPay","yopaybrl-pix":"YoPay",$fragment$);
    if (select md5(prosrc) from pg_proc where oid=fn) is distinct from expected then
      raise exception 'unexpected result for %',fn;
    end if;
  else
    raise exception 'unexpected baseline for %',fn;
  end if;

  fn := 'private.dashboard_admin_live_confirmed_usdt_provider(text,text)'::regprocedure;
  select prosrc into strict src from pg_proc
    where oid=fn and proowner='postgres'::regrole and not prosecdef and provolatile='i'
      and proconfig=array['search_path=""'] and proacl::text='{postgres=X/postgres}';
  expected := '282893640eedabc1356646e245022dfe';
  if md5(src)=expected then
    null;
  elsif md5(src)='be222c60ed52dd6f5e0fe9297e57a9fe' then
    execute replace(replace(pg_get_functiondef(fn),
      $needle$"巴基斯坦"}$countries$$needle$, $needle$"巴基斯坦","巴西":"巴西","BR":"巴西","胖虎巴西":"巴西","BR_PANGHU":"巴西"}$countries$$needle$),
      $fragment$   when '巴基斯坦' then$fragment$,
      $fragment$   when '巴西' then $brconfirmed${"univepaybrl-pix":"UnivePay"}$brconfirmed$::jsonb
   when '巴基斯坦' then$fragment$);
    if (select md5(prosrc) from pg_proc where oid=fn) is distinct from expected then
      raise exception 'unexpected result for %',fn;
    end if;
  else
    raise exception 'unexpected baseline for %',fn;
  end if;

  if exists (select from (values
    ('巴西','Univepay','UnivePay'),('巴西','UnivePayBRL-PIX','UnivePay'),
    ('巴西','EPay(BRL)(二)','EPay'),('BR','BestPayBRL-PIX','BestPay'),
    ('BR_PANGHU','dp-qqpay','QQPay'),('胖虎巴西','GdpPayBRL-PIX','GDP支付'),
    ('巴西','QQPay(BRL)(二)','QQPay'),('巴西','PIX41','PIX41'),
    ('印度','UnivePayBRL-PIX','UnivePayBRL-PIX')
  ) t(country,raw,desired)
  where private.dashboard_admin_live_provider_alias(country,raw) is distinct from desired)
    or private.dashboard_admin_live_confirmed_usdt_provider('巴西','UnivePayBRL-PIX') is distinct from 'UnivePay'
    or private.dashboard_admin_live_confirmed_usdt_provider('巴西','EPay') is not null then
    raise exception 'Brazil provider assertion failed';
  end if;
end;
$br_update$;
commit;
