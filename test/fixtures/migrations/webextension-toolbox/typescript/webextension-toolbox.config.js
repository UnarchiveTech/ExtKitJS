module.exports = {
  webpack: (config, { dev, vendor }) => {
    config.devtool = dev ? "inline-source-map" : false;
    return config;
  },
};
