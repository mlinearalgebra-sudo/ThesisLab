# frozen_string_literal: true
require_relative 'base_bridge'
require_relative 'document_import'

port = Integer(ENV.fetch('THESISLAB_EXPERIMENT_PORT', '43174'))
origins = BridgeOrigins.new(port, ENV['THESISLAB_PUBLIC_ORIGIN'], ENV['THESISLAB_REQUIRE_CF_ACCESS'])

# Revalidate unversioned ES modules on reloads during local development.
class ExperimentServer < LocalServer
  def service(req, res)
    super
    if req.path == '/' || req.path.end_with?('.html', '.mjs', '.css')
      res['Cache-Control'] = 'no-cache'
      res['Referrer-Policy'] = 'same-origin'
    end
  end
end

server = ExperimentServer.new(BindAddress: '127.0.0.1', Port: port, BridgeOrigins: origins, DocumentRoot: File.expand_path('../app', __dir__),
  DocumentRootOptions: { FancyIndexing: false }, AccessLog: [], Logger: WEBrick::Log.new($stderr, WEBrick::Log::WARN),
  MimeTypes: WEBrick::HTTPUtils::DefaultMimeTypes.merge('mjs' => 'text/javascript'), DoNotReverseLookup: true)
importer = DocumentImport.new(origins.origins.keys)
server.mount_proc('/_thesislab/import') { |req, res| importer.call(req, res) }
server.mount_proc('/_thesislab') do |req, res|
  res['Content-Type'] = 'application/json; charset=utf-8'
  res['Cache-Control'] = 'no-store'
  if req.request_method == 'GET' && req.path == '/_thesislab/health'
    res.body = JSON.generate(runtime: 'local-import-v1')
  else
    res.status = 404
    res.body = JSON.generate(error: '未知本机服务接口。')
  end
end
%w[INT TERM].each { |sig| trap(sig) { server.shutdown } }
server.start
