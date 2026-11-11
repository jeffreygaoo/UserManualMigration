"""Shared raster validation. Inspect dimensions before loading or decoding pixels."""
from .timing import timed, stage
import io
import warnings
from PIL import Image, UnidentifiedImageError
from .errors import FactoryError

MAX_BYTES = 20 * 1024**2
MAX_PIXELS = 40_000_000
FORMATS = {'PNG','JPEG','GIF','WEBP','BMP','TIFF'}


@timed('image_validate')
def inspect_image(data, max_bytes=MAX_BYTES):
    if len(data) > max_bytes:
        raise FactoryError('ASSET_LIMIT','Image exceeds byte limit')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error',Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if image.format not in FORMATS:
                    raise FactoryError('ASSET_INVALID','Unsupported raster image format')
                if image.width*image.height>MAX_PIXELS:
                    raise FactoryError('ASSET_LIMIT','Image exceeds 40 million pixels')
                if getattr(image,'n_frames',1)>1:
                    raise FactoryError('ASSET_INVALID','Animated or multi-frame images are not supported')
                result={'width':image.width,'height':image.height,'format':image.format,
                        'mime':Image.MIME.get(image.format,'application/octet-stream')}
                image.verify()
                return result
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, EOFError, OverflowError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise FactoryError('ASSET_INVALID','Image is corrupt or unsafe') from None
