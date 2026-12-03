// PM2 配置（可选）。宝塔面板的「Node 项目」已自带进程守护，可不使用本文件。
module.exports = {
  apps: [
    {
      name: 'musicxml-fix',
      script: 'server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '300M',
      env: {
        NODE_ENV: 'production',
        PORT: 5171,
        HOST: '0.0.0.0',
        MAX_MB: 80,
      },
    },
  ],
};
