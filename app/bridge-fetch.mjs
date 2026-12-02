const launcherHint = '此页面未连接 Mac 桥接服务，请检查启动器或工作台地址。';
const loginHint = '登录会话可能已失效或未通过 Access 验证，请刷新页面重新登录后重试。';

export async function bridgeFetch(path, options) {
  const https = location.protocol === 'https:';
  if (!https && !(location.protocol === 'http:' && ['127.0.0.1','localhost'].includes(location.hostname)))
    throw Error(launcherHint);
  let res;
  try {
    res = await fetch(path, {...options, credentials:'same-origin', mode:'cors',
      redirect:'error', cache:'no-store', referrerPolicy:'same-origin'});
  } catch (error) {
    if (error instanceof TypeError && !options.signal?.aborted) throw Error(https ? loginHint : launcherHint);
    throw error;
  }
  const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (res.status === 404) throw Error(launcherHint);
  if (https && type === 'text/html') throw Error(loginHint);
  if (type !== 'application/json') throw Error(launcherHint);
  const data = await res.json();
  if (!res.ok) throw Error('本机服务 HTTP ' + res.status + ' · ' + (data.error || '请求失败'));
  return data;
}
