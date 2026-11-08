"""Generate a data-free API contract from the current request and response models."""
from pathlib import Path
from manual_factory.api import create_app
from manual_factory.settings import Settings
from manual_factory.storage import atomic_json

app=create_app(Settings(Path('.poc/openapi-generation')))
target=Path('docs/openapi.json')
atomic_json(target,app.openapi())
print('OpenAPI written:',target)
