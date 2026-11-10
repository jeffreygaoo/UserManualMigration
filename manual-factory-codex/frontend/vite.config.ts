import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins:[react()],
  server:{proxy:{'/api':'http://127.0.0.1:8000','/health':'http://127.0.0.1:8000'}},
  build:{outDir:'dist',rolldownOptions:{output:{codeSplitting:{groups:[{name:'react-vendor',test:/node_modules[\\/](react|react-dom|scheduler)[\\/]/}]}}}},
});
