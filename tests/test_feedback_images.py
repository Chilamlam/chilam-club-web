import hashlib
import io
import unittest
from unittest.mock import Mock, patch

from PIL import Image
import requests
from streamlit.testing.v1 import AppTest

import feedback_images as images
import feedback_ui


def screenshot():
    raw=io.BytesIO()
    Image.new('RGB',(120,80),'white').save(raw,'PNG')
    return raw.getvalue()


def form():
    import feedback_ui
    feedback_ui.render_feedback_form('行情与技术')


class ImageStorageTests(unittest.TestCase):
    def test_normalizes_real_images_and_rejects_disguised_invalid_or_large_files(self):
        result=images.prepare(screenshot())
        with Image.open(io.BytesIO(result)) as image:
            self.assertEqual(image.format,'JPEG')
            self.assertEqual(image.size,(120,80))
            self.assertFalse(image.getexif())
        for raw in (b'',b'<svg onload="alert(1)"></svg>',b'not a jpg',b'x'*(images.MAX_BYTES+1)):
            with self.subTest(size=len(raw)),self.assertRaises(ValueError):
                images.prepare(raw)
        with patch.object(images,'MAX_PIXELS',10),self.assertRaises(ValueError):
            images.prepare(screenshot())

    def test_upload_uses_receipt_id_and_content_hash_for_idempotent_retry(self):
        content=images.prepare(screenshot())
        name=hashlib.sha256(content).hexdigest()+'.jpg'
        with patch.object(images,'_request') as request:
            self.assertIsNone(images.upload(2,content))
        request.assert_called_once_with('POST','object/site-feedback/2/'+name,data=content,
            headers={'Content-Type':'image/jpeg','x-upsert':'true'})
        with patch.object(images,'_request') as request:
            for bad in ('../2',0,-1,True):
                with self.subTest(bad=bad),self.assertRaises(ValueError):images.upload(bad,content)
            request.assert_not_called()

    def test_failed_upload_keeps_safe_retry_message(self):
        with patch.object(images,'_request',side_effect=requests.Timeout('private backend detail')):
            message=images.upload(2,b'image')
        self.assertIn('文字反馈已收到',message)
        self.assertNotIn('private',message)

    def test_read_uses_private_object_path_and_checks_hash(self):
        content=images.prepare(screenshot())
        name=hashlib.sha256(content).hexdigest()+'.jpg'
        listing=Mock();listing.json.return_value=[{'name':name}]
        download=Mock();download.__enter__=Mock(return_value=download);download.__exit__=Mock(return_value=False)
        download.raw=io.BytesIO(content)
        with patch.object(images,'_request',side_effect=[listing,download]) as request:
            result,error=images.load(2)
        self.assertIsNone(error);self.assertEqual(result,content)
        self.assertEqual(request.call_args.args[1],'object/authenticated/site-feedback/2/'+name)
        listing.json.return_value=[{'name':'../elsewhere.jpg'}]
        with patch.object(images,'_request',return_value=listing) as request:
            result,error=images.load(2)
        self.assertIsNone(result);self.assertTrue(error);self.assertEqual(request.call_count,1)


class ScreenshotFormTests(unittest.TestCase):
    def test_failed_text_insert_never_uploads_an_unowned_attachment(self):
        with patch.object(feedback_ui.auth,'is_logged_in',return_value=True), \
             patch.object(feedback_ui.auth,'get_user_id',return_value=42), \
             patch.object(feedback_ui.st,'file_uploader',return_value=io.BytesIO(screenshot())), \
             patch.object(feedback_ui.database,'create_site_feedback',return_value=(None,{'message':'offline'})), \
             patch.object(images,'upload') as upload:
            app=AppTest.from_function(form).run()
            app.text_area[0].set_value('侧栏收起后留下空白，截图如下')
            next(x for x in app.button if x.label=='提交反馈').click().run()
        self.assertFalse(app.exception)
        upload.assert_not_called()

    def test_attachment_retry_reuses_text_receipt_and_clears_pending_bytes(self):
        with patch.object(feedback_ui.auth,'is_logged_in',return_value=True), \
             patch.object(feedback_ui.auth,'get_user_id',return_value=42), \
             patch.object(feedback_ui.st,'file_uploader',return_value=io.BytesIO(screenshot())), \
             patch.object(feedback_ui.database,'create_site_feedback',return_value=({'id':31},None)) as save, \
             patch.object(images,'upload',side_effect=['retry',None]) as upload:
            app=AppTest.from_function(form).run()
            app.text_area[0].set_value('侧栏收起后留下空白，截图如下')
            next(x for x in app.button if x.label=='提交反馈').click().run()
            self.assertFalse(app.exception)
            self.assertTrue(app.session_state[feedback_ui._SUBMITTED_KEY]['pending_image'])
            next(x for x in app.button if x.label=='重试上传截图').click().run()
        self.assertFalse(app.exception)
        self.assertEqual(save.call_count,1)
        self.assertEqual(upload.call_count,2)
        self.assertTrue(app.session_state[feedback_ui._SUBMITTED_KEY]['image_saved'])
        self.assertNotIn('pending_image',app.session_state[feedback_ui._SUBMITTED_KEY])


if __name__=='__main__':unittest.main()
