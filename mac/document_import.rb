# frozen_string_literal: true

require 'base64'
require 'ipaddr'
require 'net/http'
require 'securerandom'
require 'socket'
require 'tmpdir'
require 'timeout'
require 'uri'

# Only an extension and raw bytes cross the
# loopback boundary. User-controlled names are never used as local paths.
class DocumentImport
  MAX_FILE = 16 * 1024 * 1024
  MAX_TEXT = 1024 * 1024
  FORMATS = %w[pdf docx doc png jpg jpeg webp heic heif tif tiff gif].freeze

  def initialize(hosts)
    @tokens = hosts.map { |host| [host, SecureRandom.hex(32)] }.to_h
    @slot = Mutex.new
  end

  def call(req, res)
    res['Content-Type'] = 'application/json; charset=utf-8'
    res['Cache-Control'] = 'no-store'
    # A refused upload should not be drained by WEBrick for connection reuse.
    res.keep_alive = false
    token = @tokens.fetch(req['host'].downcase)
    if req.path == '/_thesislab/import/session' && req.request_method == 'GET'
      raise BridgeError.new(403, '请求须来自本机工作台。') unless req['x-thesislab-client'] == '1'
      res.body = JSON.generate(token: token, busy: @slot.locked?, fetchImage: true)
      return
    end
    if req.path == '/_thesislab/import/fetch-image' && req.request_method == 'POST'
      unless req['x-thesislab-token'] == token
        raise BridgeError.new(403, '本机导入授权无效，请刷新页面后重试。')
      end
      length = req['content-length'].to_s
      unless !req['transfer-encoding'] && /\A\d+\z/.match?(length) && length.to_i.between?(1, 4096)
        raise BridgeError.new(413, '图片地址参数过大。')
      end
      payload = JSON.parse(req.body.to_s)
      url = payload.is_a?(Hash) ? payload['url'].to_s.strip : ''
      res.body = JSON.generate(fetch_remote_image(url))
      return
    end
    format = req.path.delete_prefix('/_thesislab/import/')
    raise BridgeError.new(404, '未知导入格式。') unless req.request_method == 'POST' && FORMATS.include?(format)
    unless req['x-thesislab-token'] == token
      raise BridgeError.new(403, '本机导入授权无效，请从工作台重新选择文件。')
    end
    raise BridgeError.new(415, '导入需要二进制文件。') unless req['content-type'] == 'application/octet-stream'
    length = req['content-length'].to_s
    unless !req['transfer-encoding'] && /\A\d+\z/.match?(length) && length.to_i.between?(1, MAX_FILE)
      raise BridgeError.new(413, '文件须为 1 字节至 16 MiB，请拆分后重试。')
    end
    raise BridgeError.new(409, '本机正在提取另一份文件，请稍后重试。') unless @slot.try_lock
    begin
      Dir.mktmpdir('thesislab-import-') do |dir|
        path = File.join(dir, "input.#{format}")
        Timeout.timeout(20) do
          File.open(path, 'wb', 0o600) { |f| req.body { |chunk| f.write(chunk) } }
        end
        raise BridgeError.new(400, '文件读取不完整。') unless File.size(path) == length.to_i
        res.body = JSON.generate(extract(format, path))
      end
    ensure
      @slot.unlock
    end
  rescue Timeout::Error
    res.status = 408
    res.body = JSON.generate(error: '本机导入超时，请拆分文件后重试。')
  rescue BridgeError => e
    res.status = e.status
    res.body = JSON.generate(error: e.message)
  rescue StandardError
    res.status = 500
    res.body = JSON.generate(error: '本机导入失败，请检查启动器和命令行工具。')
  end

  def extract(format, path)
    if format == 'doc'
      unless File.binread(path, 8) == ["d0cf11e0a1b11ae1"].pack('H*')
        raise BridgeError.new(422, '无法读取此 DOC，请用 Word 另存为 DOCX。')
      end
      cmd = %w[/usr/bin/textutil -noload -format doc -convert txt -encoding UTF-8 -stdout] + [path]
    elsif format == 'docx'
      cmd = ['/usr/bin/python3', '-I', File.join(__dir__, 'docx_import.py'), path]
    else
      cmd = ['/usr/bin/swift', File.join(__dir__, 'document_import.swift'), format, path]
    end
    # Cap the pipe, including JSON escaping, without restricting the compiler's
    # module cache. A new process group lets the deadline cover child processes.
    reader, writer = IO.pipe
    raw, status = nil
    begin
      env = ENV['TMPDIR'] && Dir.exist?(ENV['TMPDIR']) ? {} : {'TMPDIR' => Dir.tmpdir, 'TMP' => nil, 'TEMP' => nil}
      pid = Process.spawn(env, *cmd, in: File::NULL, out: writer, err: File::NULL, pgroup: true)
      writer.close
      Timeout.timeout(100) do
        raw = reader.read(8 * MAX_TEXT + 1) || ''
        raise BridgeError.new(413, '提取正文过大，请拆分后重试。') if raw.bytesize > 8 * MAX_TEXT
        _, status = Process.wait2(pid)
        pid = nil
      end
    ensure
      reader.close
      writer.close unless writer.closed?
      if pid
        Process.kill('KILL', -pid) rescue nil
        Process.wait(pid) rescue nil
      end
    end
    unless status.success?
      message = format == 'doc' ? '无法读取此 DOC，请用 Word 另存为 DOCX。' : '本机提取失败，请检查文件及 Mac 命令行工具。'
      raise BridgeError.new(422, message)
    end
    raw.force_encoding('UTF-8')
    result = format == 'doc' ? {'text' => raw, 'detail' => '已提取 Word 文字，内嵌图片未识别，表格布局请对照原件。'} : JSON.parse(raw)
    raise BridgeError.new(422, result['error']) if result['error']
    text = result.fetch('text')
    raise BridgeError.new(413, '提取正文超过 1 MiB，请拆分后重试。') if text.bytesize > MAX_TEXT
    unless text.valid_encoding? && !text.include?("\x00") && text.match?(/[^[:space:]]/)
      raise BridgeError.new(422, '文件中没有可用正文。')
    end
    result
  end

  PRIVATE_RANGES = %w[
    0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16
    172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4
    ::/128 ::1/128 fc00::/7 fe80::/10 ff00::/8
  ].map { |cidr| IPAddr.new(cidr) }.freeze

  def public_ip?(ip_str)
    addr = IPAddr.new(ip_str)
    addr = addr.native if addr.ipv4_mapped?
    PRIVATE_RANGES.none? { |range| range.include?(addr) }
  rescue IPAddr::InvalidAddressError
    false
  end

  def resolve_public_uri(raw_url)
    uri = URI.parse(raw_url)
    raise BridgeError.new(400, '仅支持 HTTP/HTTPS 外部图片地址。') unless uri.is_a?(URI::HTTP) && uri.host && !uri.host.empty? && uri.userinfo.nil?
    addrs = Addrinfo.getaddrinfo(uri.host, uri.port, nil, :STREAM)
    raise BridgeError.new(422, '无法解析图片域名。') if addrs.empty?
    unless addrs.all? { |a| public_ip?(a.ip_address) }
      raise BridgeError.new(403, '禁止访问内网或本机图片地址。')
    end
    uri
  rescue URI::InvalidURIError, SocketError
    raise BridgeError.new(400, '外部图片地址无效。')
  end

  def detect_image_mime(bytes, header_ct)
    ct = header_ct.to_s.split(';').first.to_s.strip.downcase
    return 'image/png' if bytes.start_with?("\x89PNG\r\n\x1A\n".b)
    return 'image/jpeg' if bytes.start_with?("\xFF\xD8\xFF".b)
    return 'image/webp' if bytes.bytesize >= 12 && bytes[0, 4] == 'RIFF'.b && bytes[8, 4] == 'WEBP'.b
    return 'image/gif' if bytes.start_with?('GIF87a'.b, 'GIF89a'.b)
    return 'image/bmp' if bytes.start_with?('BM'.b)
    return ct if %w[image/png image/jpeg image/jpg image/webp image/gif image/avif image/bmp image/tiff].include?(ct)
    nil
  end

  def fetch_remote_image(raw_url)
    uri = resolve_public_uri(raw_url)
    3.times do
      http = Net::HTTP.new(uri.host, uri.port)
      http.use_ssl = (uri.scheme == 'https')
      http.open_timeout = 8
      http.read_timeout = 12
      req = Net::HTTP::Get.new(uri.request_uri)
      req['User-Agent'] = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      req['Accept'] = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      body = +''.b
      response = nil
      http.request(req) do |resp|
        response = resp
        if resp.is_a?(Net::HTTPRedirection) && resp['location']
          break
        end
        raise BridgeError.new(422, "外部图片拉取失败（HTTP #{resp.code}）。") unless resp.is_a?(Net::HTTPSuccess)
        resp.read_body do |chunk|
          body << chunk
          raise BridgeError.new(413, '外部图片超过 16 MiB 上限。') if body.bytesize > MAX_FILE
        end
      end
      if response.is_a?(Net::HTTPRedirection) && response['location']
        uri = resolve_public_uri(URI.join(uri.to_s, response['location']).to_s)
        next
      end
      mime = detect_image_mime(body, response['content-type'])
      raise BridgeError.new(422, '目标地址未返回有效图片。') unless mime
      mime = 'image/jpeg' if mime == 'image/jpg'
      ext = { 'image/png' => 'png', 'image/jpeg' => 'jpg', 'image/webp' => 'webp', 'image/gif' => 'gif', 'image/bmp' => 'bmp' }[mime] || 'jpg'
      base = File.basename(uri.path.to_s).gsub(/[^A-Za-z0-9._-]/, '')
      base = '外链图片' if base.empty? || base.length > 40
      filename = base.include?('.') ? base : "#{base}.#{ext}"
      return { 'base64' => Base64.strict_encode64(body), 'mimeType' => mime, 'filename' => filename }
    end
    raise BridgeError.new(422, '外部图片重定向次数过多。')
  end
end
