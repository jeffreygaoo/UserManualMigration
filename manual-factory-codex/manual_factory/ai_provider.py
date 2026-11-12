"""Bounded compatible-chat transport; errors never expose provider bodies or keys."""
import json
import re
import time
from urllib.parse import urlsplit
import httpx
from .errors import FactoryError
from .ai_network import client as ai_client

PROVIDERS={'deepseek':('https://api.deepseek.com','deepseek-flash'),
           'qwen':('https://dashscope.aliyuncs.com/compatible-mode/v1','qwen-plus')}


def endpoint(provider,base_url,allowed_hosts):
    if provider in PROVIDERS:return PROVIDERS[provider][0]
    try:
        parsed=urlsplit(base_url)
        if (provider!='custom' or parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or parsed.port not in (None,443)
            or parsed.hostname.lower() not in {h.lower() for h in allowed_hosts}
            or not re.fullmatch(r'[A-Za-z0-9./_-]*',parsed.path) or '..' in parsed.path):raise ValueError()
    except ValueError:raise FactoryError('AI_ENDPOINT_DENIED','Use an HTTPS base URL on a server-approved AI host') from None
    return base_url.rstrip('/')


def payload(config,messages,max_tokens,stream):
    body=dict(model=config['model'],messages=messages,max_tokens=max_tokens,stream=stream)
    provider=config.get('provider','deepseek')
    if provider=='deepseek':body['thinking']={'type':'disabled'}
    elif provider=='qwen':body['enable_thinking']=False
    return body


def check_status(response):
    if response.status_code!=200:
        raise FactoryError({401:'AI_AUTH',402:'AI_BALANCE',403:'AI_AUTH',429:'AI_RATE_LIMIT'}.get(response.status_code,'AI_PROVIDER_ERROR'),
                           'Model request failed; no article was changed')


def complete(config,messages,max_tokens):
    try:
        with ai_client(config,httpx.Timeout(120,connect=10)) as client:
            with client.stream('POST',config.get('base_url',PROVIDERS['deepseek'][0])+'/chat/completions',
                headers={'Authorization':'Bearer '+config['api_key']},json=payload(config,messages,max_tokens,False)) as response:
                if any(isinstance(m.get('content'),list) for m in messages) and response.status_code in (400,415,422):raise FactoryError('AI_VISION_UNSUPPORTED','模型拒绝图片输入，请确认支持视觉输入及图片数量/大小限制，或移除截图后重试')
                check_status(response);data=bytearray();start=time.monotonic()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data)>1024**2 or time.monotonic()-start>180:raise FactoryError('AI_OUTPUT_INVALID','Model response exceeds limits')
                parsed=json.loads(data)
                if config.get('_usage'):config['_usage'](parsed.get('usage'))
                choice=parsed['choices'][0];content=choice['message']['content']
                if choice['finish_reason']!='stop' or not isinstance(content,str) or not content.strip():raise ValueError()
                return content.strip()
    except httpx.TimeoutException:raise FactoryError('AI_TIMEOUT','Model request timed out') from None
    except httpx.HTTPError:raise FactoryError('AI_NETWORK','Cannot connect to the model service') from None
    except (ValueError,KeyError,IndexError,TypeError):raise FactoryError('AI_OUTPUT_INVALID','Model returned empty, truncated or invalid content') from None


def stream(config,messages,max_tokens,cancel):
    try:
        # A stalled provider releases a cancelled request within the read timeout.
        with ai_client(config,httpx.Timeout(20,connect=10)) as client:
            with client.stream('POST',config.get('base_url',PROVIDERS['deepseek'][0])+'/chat/completions',
                headers={'Authorization':'Bearer '+config['api_key']},json=payload(config,messages,max_tokens,True)) as response:
                if any(isinstance(m.get('content'),list) for m in messages) and response.status_code in (400,415,422):raise FactoryError('AI_VISION_UNSUPPORTED','模型拒绝图片输入，请确认支持视觉输入及图片数量/大小限制，或移除截图后重试')
                check_status(response);buffer='';size=0;finish=None;done=False;has_text=False;start=time.monotonic();usage=None
                for chunk in response.iter_text():
                    if cancel.is_set():raise FactoryError('AI_CANCELLED','Generation stopped')
                    size+=len(chunk.encode());buffer=(buffer+chunk).replace('\r\n','\n')
                    if size>1024**2 or time.monotonic()-start>180:raise FactoryError('AI_OUTPUT_INVALID','Model stream exceeds limits')
                    while '\n\n' in buffer:
                        event,buffer=buffer.split('\n\n',1)
                        raw='\n'.join(line[5:].lstrip(' ') for line in event.splitlines() if line.startswith('data:'))
                        if not raw:continue
                        if raw=='[DONE]':done=True;break
                        item=json.loads(raw)
                        if item.get('usage'):usage=item['usage']
                        if item.get('error'):raise ValueError()
                        if not item.get('choices'):continue
                        choice=item['choices'][0];delta=choice.get('delta',{}).get('content')
                        if choice.get('finish_reason') is not None:finish=choice['finish_reason']
                        if delta:
                            if not isinstance(delta,str):raise ValueError()
                            has_text=True;yield delta
                    if done:break
                if cancel.is_set():raise FactoryError('AI_CANCELLED','Generation stopped')
                if config.get('_usage'):config['_usage'](usage)
                if not done or finish!='stop' or not has_text:raise ValueError()
    except httpx.TimeoutException:raise FactoryError('AI_TIMEOUT','Model stream timed out') from None
    except httpx.HTTPError:raise FactoryError('AI_NETWORK','Model stream disconnected') from None
    except (ValueError,KeyError,IndexError,TypeError):raise FactoryError('AI_OUTPUT_INVALID','Model returned incomplete or invalid streaming content') from None


def list_models(config):
    """Bounded read-only discovery; upstream bodies and credentials never escape."""
    try:
        with ai_client(config,httpx.Timeout(20,connect=10)) as client:
            with client.stream('GET',config['base_url']+'/models',headers={'Authorization':'Bearer '+config['api_key']}) as response:
                if response.status_code in (404,405,501):
                    raise FactoryError('AI_MODELS_UNAVAILABLE','该服务未提供模型列表，请手动填写模型ID')
                check_status(response)
                body=bytearray();start=time.monotonic()
                for chunk in response.iter_bytes():
                    body.extend(chunk)
                    if len(body)>1024**2 or time.monotonic()-start>30:raise FactoryError('AI_MODELS_LIMIT','模型列表过大或查询超时，请手动填写模型ID')
                data=json.loads(body)
                rows=data.get('data') if isinstance(data,dict) else None
                if not isinstance(rows,list):raise ValueError()
                models=set();skipped=0
                for row in rows:
                    model=row.get('id') if isinstance(row,dict) else None
                    if (not isinstance(model,str) or not re.fullmatch(r'[A-Za-z0-9_./:-]{1,100}',model)
                        or config['api_key'] in model or re.search(r'(?i)sk-|ghp_|github_pat_',model)):
                        skipped+=1;continue
                    models.add(model)
                    if len(models)>1000:raise FactoryError('AI_MODELS_LIMIT','模型列表超过1000项，请手动填写模型ID')
                return dict(models=sorted(models,key=lambda m:(m.casefold(),m)),skipped=skipped)
    except httpx.TimeoutException:raise FactoryError('AI_TIMEOUT','查询模型列表超时，可重试或手动填写') from None
    except httpx.HTTPError:raise FactoryError('AI_NETWORK','无法连接模型服务，可重试或手动填写') from None
    except (ValueError,KeyError,TypeError,RecursionError):raise FactoryError('AI_MODELS_INVALID','服务返回的模型列表格式不兼容，请手动填写模型ID') from None
