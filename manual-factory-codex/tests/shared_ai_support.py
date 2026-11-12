from unittest.mock import patch
KEY='test-key-not-a-real-provider-secret'
DNS=[(2,1,6,'',('93.184.216.34',443))]
def configure(test):
    test.service.ai_shared.keys.persistent=False
    test.service.ai.credentials.persistent=False
    # Keep direct legacy engine unit tests independent of the public routing.
    test.service.ai.configure(test.alice,KEY,'deepseek-flash')
    with patch('manual_factory.ai_network.socket.getaddrinfo',return_value=DNS):
        item=test.request('POST','/ai/connections',dict(name='Shared fixture',provider='deepseek',api_key=KEY,models=['deepseek-flash'],default_model='deepseek-flash',enabled=True),account='a',status=201)
    test.shared_connection=item
    test.request('PUT',test.base+'/ai/preference',dict(connection_id=item['id'],model='deepseek-flash',expected_version=0))
    return test.request('GET','/ai/config')
