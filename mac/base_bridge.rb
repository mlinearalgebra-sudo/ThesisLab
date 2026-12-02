# frozen_string_literal: true
require 'json'
require 'webrick'

class BridgeError < StandardError
  attr_reader :status

  def initialize(status, message)
    super(message)
    @status = status
  end
end

# Validate the public origin once. Route by the original Host, never by a forwarded header.
class BridgeOrigins
  attr_reader :origins

  def initialize(port, public_origin, require_access)
    @local_host = "127.0.0.1:#{port}"
    @origins = { @local_host => "http://#{@local_host}" }
    @require_access = require_access != '0'
    return unless public_origin
    match = %r{\Ahttps://([a-zA-Z0-9.-]+)(?::([1-9][0-9]{0,4}))?\z}.match(public_origin)
    abort 'THESISLAB_PUBLIC_ORIGIN 需要 HTTPS 主机名及可选端口。' unless match
    name, port_text = match.captures
    labels = name.split('.', -1)
    unless name.length <= 253 && labels.all? { |v| /\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z/i.match?(v) } &&
           (!port_text || port_text.to_i <= 65535)
      abort 'THESISLAB_PUBLIC_ORIGIN 主机名或端口无效。'
    end
    host = name.downcase
    host += ":#{port_text}" if port_text && port_text != '443'
    abort 'THESISLAB_PUBLIC_ORIGIN 与本机入口冲突。' if host == @local_host
    @origins[host] = "https://#{host}"
  end

  def authorize(req)
    host = req['host'].to_s.downcase
    origin = @origins.fetch(host) { raise BridgeError.new(403, '工作台 Host 无效。') }
    if host != @local_host && @require_access &&
       %w[cf-access-jwt-assertion cf-access-authenticated-user-email].all? { |h| req[h].to_s.strip.empty? }
      raise BridgeError.new(403, '此公网入口需经 Cloudflare Access 鉴权访问。')
    end
    return unless req.path == '/_thesislab' || req.path.start_with?('/_thesislab/')
    if req['sec-fetch-site'] == 'cross-site' || ((req['origin'] || req.request_method == 'POST') && req['origin'] != origin)
      raise BridgeError.new(403, "浏览器未能确认页面来源。请从 #{origin}/ 打开工作台。")
    end
  end
end

class LocalServer < WEBrick::HTTPServer
  def service(req, res)
    res['X-Content-Type-Options'] = 'nosniff'
    res['X-Frame-Options'] = 'DENY'
    res['Referrer-Policy'] = 'no-referrer'
    config.fetch(:BridgeOrigins).authorize(req)
    super
  rescue BridgeError => e
    res.keep_alive = false
    res.status = e.status
    res['Cache-Control'] = 'no-store'
    res['Content-Type'] = 'application/json; charset=utf-8'
    res.body = JSON.generate(error: e.message)
  end
end
