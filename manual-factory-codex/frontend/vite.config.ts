import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins:[react()],
  server:{proxy:{'/api':'http://127.0.0.1:8000','/health':'http://127.0.0.1:8000'}},
  build:{outDir:'dist',rolldownOptions:{output:{codeSplitting:{groups:[{name:'editor-vendor',test:/node_modules[\\/]@tiptap/},{name:'document-vendor',test:/node_modules[\\/](prosemirror|@tanstack|orderedmap|rope-sequence|w3c-keyname)/},{name:'react-vendor',test:/node_modules[\\/](react|react-dom|scheduler)[\\/]/}]}}}},
});
