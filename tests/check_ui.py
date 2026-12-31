"""Run via npm run test:ui. Only the isolated Miniflare backend is used."""
import sys
from urllib.parse import urlsplit
from pathlib import Path
from playwright.sync_api import sync_playwright

project = Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge', headless=True)
    page = browser.new_page(viewport={'width':1180,'height':824})
    page.set_default_timeout(20000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    backend = sys.argv[1]
    assert urlsplit(backend).hostname in ('127.0.0.1', 'localhost')
    def asset(route):
        path = urlsplit(route.request.url).path.lstrip('/') or 'index.html'
        source = (project / 'dist' / path).resolve()
        assert source.is_relative_to(project / 'dist')
        route.fulfill(path=source) if source.is_file() else route.abort()
    attempts = []
    interrupt = True
    def api(route):
        dest = route.request.url.replace('http://127.0.0.1:8788', backend, 1)
        if '/admin/uploads/' in dest and route.request.method == 'PUT':
            part = int(urlsplit(dest).path.split('/')[-1])
            attempts.append(part)
            if part == 2 and (interrupt or attempts.count(2) == 2):
                route.abort('connectionreset')
                return
        route.fulfill(response=route.fetch(url=dest,max_retries=2))
    page.route('http://127.0.0.1:1420/**', asset)
    page.route('http://127.0.0.1:8788/**', api)
    page.goto('http://127.0.0.1:1420/')
    page.locator('.news').wait_for()
    shots = project / 'screenshots'
    shots.mkdir(exist_ok=True)

    def click(label):
        page.get_by_role('button',name=label, exact=True).first.click()

    def header_layout():
        return page.evaluate("""() => ['header', '.logo', 'nav', '.search', '.account'].map(s => {
            const {top, height} = document.querySelector(s).getBoundingClientRect()
            return [top, height]
        })""")

    def fixed_positions():
        return page.evaluate("""() => Array.from(document.querySelectorAll(
            'header,main > .head,main > .filters,main > p,footer'
        ), el => el.getBoundingClientRect().top)""")

    def check_rail():
        page.wait_for_selector('.scroll-overlay',state='visible')
        assert page.evaluate("""() => {
            const bounds = s => document.querySelector(s).getBoundingClientRect()
            const bar = bounds('.scroll-overlay'), list = bounds('#app-list')
            return bar.top >= list.top && bar.bottom <= list.bottom &&
                   list.top >= bounds('header').bottom && list.bottom <= bounds('footer').top &&
                   document.documentElement.scrollHeight === innerHeight
        }""")

    at_end = """() => {
        const list = document.querySelector('#app-list')
        return list.scrollTop > 0 && list.scrollHeight - list.scrollTop - list.clientHeight <= 1
    }"""
    at_top = "document.querySelector('#app-list').scrollTop === 0"

    # Maximized 1920px-wide Windows desktop at 125% scaling, plus short windows.
    for w,h in [(375,800),(800,610),(1280,720),(1536,790),(1920,987),(1180,760),(1180,768),(1180,824)]:
        page.set_viewport_size({'width':w,'height':h})
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        if w >= 1180:
            assert page.evaluate('document.documentElement.scrollHeight <= innerHeight')
            size = page.locator('#app-list').evaluate('e => [e.scrollHeight, e.clientHeight]')
            assert size[0] <= size[1], (w, h, size)
            assert page.locator('.news').evaluate('e => e.getBoundingClientRect().bottom <= innerHeight')
        if w >= 800:
            expected = header_layout()
            for tab in ('分类', '应用库', '发现'):
                click(tab)
                assert header_layout() == expected, (w, h, tab, expected, header_layout())
        if w == 800:
            check_rail()
            page.locator('#app-list').hover()
            page.mouse.wheel(0, 1200)
            page.wait_for_function(at_end)
            page.keyboard.press('Home')
            page.wait_for_function(at_top)
        page.screenshot(path=shots/f'home-{w}.png',full_page=True)
    click('摄影')
    assert page.locator('.grid .row').count()==2
    click('查看详情')
    click('收藏')
    def check_backdrop():
        page.mouse.click(6,6)
        assert page.locator('dialog').is_visible()
    check_backdrop()
    page.locator('dialog').screenshot(path=shots/'login.png')
    page.locator('input[name=login]').fill('admin')
    page.locator('input[name=password]').fill('123456')
    page.get_by_role('dialog').get_by_role('button',name='登录',exact=True).click()
    page.get_by_role('button',name='个人中心').wait_for(timeout=20000)
    click('收藏')
    page.get_by_text('已收藏',exact=True).wait_for()
    with page.expect_download() as download:
        click('获取声屿')
    assert download.value.path().read_bytes() == b'sample package, never executed'
    # The same window must keep its full content width on short and long pages.
    page.set_viewport_size({'width':1536,'height':790})
    click('发现')
    def horizontal_layout():
        return page.evaluate("""() => ['header .wrap','main','footer'].map(s => {
            const {left,width} = document.querySelector(s).getBoundingClientRect()
            return [left,width]
        })""")
    baseline = horizontal_layout()
    rail = page.locator('.scroll-overlay')
    rail.wait_for(state='hidden')
    click('管理')
    click('成员与邀请')
    check_backdrop()
    click('生成邀请码')
    page.locator('.new-code code').wait_for()
    invitation=page.locator('.new-code code').inner_text()
    assert len(invitation)==6 and any(c.isdigit() for c in invitation) and any(c.isalpha() for c in invitation)
    page.locator('dialog').screenshot(path=shots/'members-test.png')
    member = page.locator('.member').filter(has_text='tester2')
    assert page.locator('.member').filter(has_text='admin').get_by_text('重置密码').count()==0
    resets = []
    page.on('request', lambda r: resets.append(r.url) if r.url.endswith('/reset-password') else None)
    member.get_by_text('重置密码').click()
    assert 'tester2' in page.locator('.reset-target').inner_text()
    assert page.locator('[name=current]').count()==0
    check_backdrop()
    page.locator('dialog').screenshot(path=shots/'member-reset.png')
    page.locator('[name=next]').fill('cancelled-password')
    page.locator('[name=repeat]').fill('cancelled-password')
    click('取消')
    member.get_by_text('重置密码').click()
    assert page.locator('[name=next]').input_value()==''
    assert page.locator('[name=repeat]').input_value()==''
    page.locator('[name=next]').fill('ui-member-password')
    page.locator('[name=repeat]').fill('a-different-password')
    click('确认重置')
    page.get_by_text('两次输入的新密码不一致').wait_for()
    page.locator('[name=repeat]').fill('ui-member-password')
    with page.expect_request(lambda r: r.url.endswith('/reset-password')) as reset:
        click('确认重置')
    assert 'ui-member-password' not in reset.value.post_data
    page.get_by_text('已重置「tester2」的密码').wait_for()
    assert len(resets)==1
    assert page.locator('.new-code code').inner_text()==invitation
    page.keyboard.press('Escape')
    check_rail()
    fixed = fixed_positions()
    assert page.evaluate('document.documentElement.clientWidth === innerWidth')
    assert horizontal_layout() == baseline
    handle = rail.locator('span').bounding_box()
    page.mouse.move(handle['x'] + handle['width']/2, handle['y'] + 8)
    page.wait_for_function('getComputedStyle(document.querySelector(".scroll-overlay")).opacity === "1"')
    page.screenshot(path=shots/'library-overlay.png')
    page.mouse.down()
    page.mouse.move(1530,785,steps=5)
    page.mouse.up()
    page.wait_for_function(at_end)
    assert fixed_positions() == fixed
    assert horizontal_layout() == baseline
    page.mouse.move(400,400)
    page.wait_for_function('getComputedStyle(document.querySelector(".scroll-overlay")).opacity === "0"')
    assert horizontal_layout() == baseline
    click('应用库')
    click('我的收藏')
    rail.wait_for(state='hidden')
    page.wait_for_function(at_top)
    assert horizontal_layout() == baseline
    assert '声屿' in page.locator('main').inner_text()
    page.reload()
    page.get_by_role('button',name='重新下载声屿').wait_for()
    page.locator('input').fill('白噪音')
    assert page.locator('.grid .row').count()==1
    click('清除搜索')
    click('管理')
    check_rail()
    fixed = fixed_positions()
    first = page.locator('.row').first.bounding_box()
    page.locator('#app-list').hover()
    page.mouse.wheel(0, 1300)
    page.wait_for_function(at_end)
    assert fixed_positions() == fixed
    assert page.locator('.row').first.bounding_box()['y'] < first['y']
    assert page.locator('.row').last.evaluate("""el => el.getBoundingClientRect().bottom <=
        document.querySelector('#app-list').getBoundingClientRect().bottom + 1""")
    page.keyboard.press('Home')
    page.wait_for_function(at_top)
    page.keyboard.press('End')
    page.wait_for_function(at_end)
    page.keyboard.press('Home')
    page.wait_for_function(at_top)
    page.locator('.row').nth(1).get_by_text('设为精选').click()
    page.get_by_text('首页精选').wait_for()
    page.locator('.row').first.get_by_text('设为精选').click()
    page.locator('.row').first.get_by_text('首页精选').wait_for()
    assert page.get_by_text('首页精选').count()==1
    assert page.locator('.row').nth(1).get_by_text('设为精选').is_visible()
    click('发现')
    assert page.locator('.hero h1').inner_text()=='声屿'
    assert page.locator('.hero .tag').inner_text()=='本周精选'
    assert page.locator('.hero[aria-roledescription="轮播"]').count()==0
    page.locator('.hero .link').press('ArrowRight')
    assert page.locator('.hero h1').inner_text()=='声屿'
    click('管理')
    click('取消精选声屿')
    page.locator('.row').first.get_by_text('设为精选').wait_for()
    assert page.get_by_text('首页精选').count()==0
    click('发现')
    assert page.locator('.hero .tag').inner_text()=='应用推荐'
    click('管理')
    page.locator('.row').nth(1).get_by_text('设为精选').click()
    page.locator('.row').nth(1).get_by_text('首页精选').wait_for()
    click('发现')
    assert page.locator('.hero h1').inner_text()=='光屿'
    click('管理')
    page.locator('.row').nth(2).get_by_text('下架').click()
    page.get_by_text('上架',exact=True).wait_for()
    click('已下架')
    page.locator('input[type=search]').fill('轻笺')
    assert page.locator('article.row').count()==1
    page.get_by_label('按分类筛选').select_option('工具')
    page.get_by_label('按访问权限筛选').select_option('owner')
    page.get_by_text('没有符合筛选条件的应用').wait_for()
    click('重置筛选')
    assert page.locator('article.row').count()==8
    click('精选')
    assert page.locator('article.row').count()==1
    click('全部')
    click('添加应用')
    page.set_viewport_size({'width': 900,'height': 610})
    check_backdrop()
    page.locator('dialog').screenshot(path=shots/'editor-small.png')
    def fixed_editor():
        return page.evaluate("""() => ['.edit-title','.close','.edit-actions'].map(selector => {
            const r=document.querySelector(selector).getBoundingClientRect()
            return [r.top,r.bottom]
        })""")
    fixed_edit=fixed_editor()
    assert all(a >= 0 and b <= 610 for a,b in fixed_edit)
    assert page.locator('.edit-scroll').evaluate('e=>e.scrollHeight>e.clientHeight')
    page.locator('.edit-scroll').evaluate('e=>e.scrollTop=e.scrollHeight')
    assert fixed_edit==fixed_editor()
    page.set_viewport_size({'width':1536,'height':790})
    page.locator('.edit-scroll').evaluate('e=>e.scrollTop=0')
    page.locator('[name=name]').fill('测试上传')
    page.locator('[name=summary]').fill('仅本人可见')
    # Pass bytes so Chromium includes the file when Playwright proxies the multipart request.
    page.get_by_label('选择精选横幅').set_input_files(
        {'name':'cover.png','mimeType':'image/png','buffer':(project/'src-tauri/icons/icon.png').read_bytes()})
    page.locator('.banner-preview .custom-banner').wait_for()
    page.locator('[name=package]').set_input_files(
        {'name': 'sample.msi', 'mimeType':'application/octet-stream', 'buffer':bytes(8*1024*1024)+b'fixture'})
    check_backdrop()
    assert page.locator('[name=name]').input_value()=='测试上传'
    page.locator('dialog').screenshot(path=shots/'editor-filled.png')
    click('保存并上架')
    page.get_by_text('重试 1/3',exact=False).wait_for()
    click('暂停')
    page.get_by_text('已暂停，点击继续上传').wait_for()
    interrupt = False
    click('继续上传')
    page.get_by_text('测试上传',exact=True).wait_for()
    assert attempts == [1,2,2,2], attempts
    print('PASS - paused on network loss, resumed at part 2 and retried')
    click('编辑')
    check_backdrop()
    assert page.locator('[name=name]').input_value()=='测试上传'
    page.get_by_role('button',name='更换横幅').wait_for(timeout=4000)
    page.locator('.banner-preview .custom-banner').wait_for()
    click('恢复星空')
    assert not page.locator('.banner-preview .custom-banner').count()
    page.locator('[name=name]').fill('私有应用')
    click('保存更改')
    page.get_by_text('私有应用',exact=True).wait_for()
    page.screenshot(path=shots/'manage.png',full_page=True)
    click('发现')
    assert page.locator('h1').inner_text()=='光屿'
    click('分类')
    assert '轻笺' not in page.locator('main').inner_text()
    click('个人中心')
    page.locator('dialog').get_by_text('admin',exact=True).wait_for()
    page.locator('dialog').screenshot(path=shots/'profile.png')
    click('修改密码')
    check_backdrop()
    page.locator('[name=current]').fill('123456')
    page.locator('[name=next]').fill('new-test-password')
    page.locator('[name=repeat]').fill('new-test-password')
    click('保存密码')
    page.get_by_text('密码已更新',exact=True).wait_for()
    click('个人中心')
    check_backdrop()
    click('退出登录')
    page.get_by_role('button',name='登录',exact=True).wait_for()
    page.get_by_text('查看详情').wait_for()
    click('分类')
    assert '私有应用' not in page.locator('main').inner_text()
    assert page.locator('nav').get_by_text('管理').count()==0
    click('登录')
    page.locator('[name=login]').fill('tester2')
    page.locator('[name=password]').fill('ui-member-password')
    page.get_by_role('dialog').get_by_role('button',name='登录',exact=True).click()
    page.get_by_title('个人中心 · tester2').wait_for()
    click('个人中心')
    click('退出登录')
    click('登录')
    click('使用邀请码注册')
    check_backdrop()
    page.locator('dialog').screenshot(path=shots/'invite-register.png')
    page.locator('[name=login]').fill('朋友甲')
    page.locator('[name=password]').fill('new-friend-account')
    page.locator('[name=confirm]').fill('new-friend-account')
    page.locator('[name=invite]').fill(invitation)
    click('注册并登录')
    page.get_by_title('个人中心 · 朋友甲').wait_for()
    assert page.locator('nav').get_by_text('管理').count()==0
    assert '私有应用' not in page.locator('main').inner_text()
    page.route('http://127.0.0.1:8788/**', lambda route: route.abort())
    page.reload()
    page.get_by_text('商店暂时离线',exact=True).wait_for()
    click('应用库')
    page.get_by_role('button', name='添加本机应用').wait_for()
    click('设置')
    check_backdrop()
    page.get_by_text('网页版由浏览器管理下载',exact=False).wait_for()
    click('关闭')

    # Test the desktop UI separately, with a fake IPC bridge and no installer execution.
    page = browser.new_page(viewport={'width':1180,'height':760})
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('http://127.0.0.1:1420/**', asset)
    page.route('http://127.0.0.1:8788/**', api)
    page.context.route('https://github.com/**', lambda route: route.abort())
    page.route('https://api.github.com/repos/1423926549/OrbitShelf/releases/latest', lambda route:
        route.fulfill(headers={'Access-Control-Allow-Origin':'*'}, json={
            'tag_name':'v9.0.0', 'draft':False, 'prerelease':False, 'assets':[{
                'name':'Orbit_9.0.0_x64-setup.exe', 'state':'uploaded', 'size':3072107,
                'digest':'sha256:' + 'a'*64,
                'browser_download_url':'https://github.com/1423926549/OrbitShelf/releases/download/v9.0.0/Orbit_9.0.0_x64-setup.exe',
            }],
        }))
    page.add_init_script(r"""
        window.isTauri = true
        const defaultPath = 'C:\\Users\\Orbit\\Downloads\\Orbit'
        const prefs = {directory:defaultPath,autoInstall:true}
        window.installs = {}
        window.fetchCount = 0
        window.updateAttempts = 0
        window.open = () => { throw Error('Desktop update must use native download') }
        window.__TAURI_INTERNALS__ = {
            metadata:{currentWindow:{label:'main'}},
            transformCallback:()=>42,
            invoke:async(cmd,args)=>{
                if(cmd==='local_apps')return []
                if(cmd==='installed_apps'){
                    window.catalogIds=args.apps.map(a=>a.id)
                    return {...window.installs}
                }
                if(cmd==='open_installed'){
                    if(!window.installs[args.id])throw Error('Missing app')
                    window.opened = args.id
                    return
                }
                if(cmd==='read_session')return null
                if(cmd==='plugin:window|is_maximized')return false
                if(cmd==='check_download_dir')return window.blockFolder ?
                    {message:'下载目录不可用：'+prefs.directory+'。Windows 拒绝了星轨的写入请求。',alternative:'D:\\Orbit\\OrbitData\\Downloads'} : null
                if(cmd==='use_local_downloads'){
                    window.blockFolder=false
                    prefs.directory='D:\\Orbit\\OrbitData\\Downloads'
                }
                if(cmd==='choose_directory'){
                    if(args.install)prefs.installDirectory=args.reset?null:'D:\\我的 Apps'
                    else prefs.directory=args.reset?defaultPath:'D:\\应用下载'
                }
                if(cmd==='change_auto_install')prefs.autoInstall=args.enabled
                if(cmd==='open_orbit_update_folder'){
                    window.shownUpdateFolder=true
                    return
                }
                if(cmd==='download_orbit_update'){
                    if(args.version!=='9.0.0'||Object.keys(args).sort().join(',')!=='progress,version')
                        throw Error('Unexpected update arguments')
                    if(++window.updateAttempts===1)throw '模拟下载中断'
                    args.progress.onmessage({phase:'downloading',percent:42})
                    await new Promise(resolve=>window.finishUpdate=resolve)
                    args.progress.onmessage({phase:'verifying',percent:100})
                    return prefs.directory+'\\Orbit_9.0.0_x64-setup.exe'
                }
                if(cmd==='fetch_package'){
                    window.fetchCount++
                    args.progress.onmessage({phase:'installing',percent:100})
                    await new Promise(resolve=>window.completeInstall=resolve)
                    window.installs[args.id]=args.version
                    return {status:'installed',path:'test.exe'}
                }
                return {...prefs}
            }
        }
    """)
    page.goto('http://127.0.0.1:1420/')
    page.locator('.news').wait_for()
    page.locator('header').screenshot(path=shots/'desktop-header.png')
    click('设置')
    check_backdrop()
    switch = page.get_by_role('switch')
    assert switch.get_attribute('aria-checked') == 'true'
    page.locator('dialog').screenshot(path=shots/'download-settings.png')
    click('更改目录')
    page.get_by_text(r'D:\应用下载').wait_for()
    click('更改安装目录')
    page.get_by_text(r'D:\我的 Apps').wait_for()
    page.get_by_text(r'D:\应用下载').wait_for()
    switch.click()
    click('关闭')
    click('设置')
    assert switch.get_attribute('aria-checked') == 'false'
    page.get_by_text(r'D:\我的 Apps').wait_for()
    click('恢复默认')
    page.get_by_text(r'C:\Users\Orbit\Downloads\Orbit').wait_for()
    page.get_by_text(r'D:\我的 Apps').wait_for()
    click('恢复默认安装目录')
    page.get_by_text('由各应用自行决定').wait_for()
    page.evaluate('window.blockFolder=true')
    click('更改目录')
    page.get_by_role('alert').wait_for()
    page.locator('dialog').screenshot(path=shots/'download-access.png')
    click('重试')
    page.get_by_role('alert').wait_for()
    page.get_by_text(r'D:\应用下载',exact=True).wait_for()
    page.evaluate('window.blockFolder=false')
    click('重新选择')
    page.get_by_text('此目录可写入').wait_for()
    page.evaluate('window.blockFolder=true')
    click('更改目录')
    click('使用备用目录')
    page.get_by_text(r'D:\Orbit\OrbitData\Downloads',exact=True).wait_for()
    page.get_by_text('此目录可写入').wait_for()
    switch.click()
    update = page.locator('.orbit-update')
    page.set_viewport_size({'width':800,'height':610})
    def settings_fit():
        assert page.locator('.settings-body').evaluate(
            'e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight')
    click('后台与通知')
    assert page.get_by_role('switch').count()==5
    settings_fit()
    click('下载与安装')
    click('检查更新')
    update.get_by_text('发现新版本 v9.0.0').wait_for()
    settings_fit()
    click('下载新版 v9.0.0')
    update.get_by_role('alert').filter(has_text='模拟下载中断').wait_for()
    click('下载新版 v9.0.0')
    update.get_by_text('42%', exact=False).wait_for()
    assert update.get_by_role('progressbar').get_attribute('value')=='42'
    assert not update.get_by_role('button', name='下载新版 v9.0.0').count()
    click('关闭')
    click('设置')
    update.get_by_text('42%', exact=False).wait_for()
    page.evaluate('window.finishUpdate()')
    update.get_by_text(r'D:\Orbit\OrbitData\Downloads\Orbit_9.0.0_x64-setup.exe', exact=False).wait_for()
    click('打开所在文件夹')
    assert page.evaluate('window.shownUpdateFolder')
    settings_fit()
    page.set_viewport_size({'width':1180,'height':760})
    assert not update.get_by_role('alert').count()
    assert page.evaluate('window.updateAttempts===2 && window.fetchCount===0')
    click('关闭')
    page.locator('main button[title^="下载并安装"]').first.click()
    page.locator('footer .transfer').get_by_text('安装中',exact=False).wait_for()
    page.evaluate('window.completeInstall()')
    page.locator('main button[title^="打开"]').first.wait_for()
    click('应用库')
    page.locator('main').get_by_text('已安装 · v',exact=False).wait_for()
    page.locator('main button[title^="打开"]').first.click()
    assert page.evaluate("window.opened===Object.keys(window.installs)[0] && window.fetchCount===1")
    page.evaluate("window.installs[window.opened]='0.0.0'; window.dispatchEvent(new Event('focus'))")
    page.locator('main button[title^="下载并安装"]').first.wait_for()
    click('设置')
    switch.click()
    click('关闭')
    page.locator('main button[title^="打开"]').first.wait_for()
    page.evaluate("window.installs={}; window.dispatchEvent(new Event('focus'))")
    page.get_by_role('button',name='重新下载',exact=False).first.wait_for()
    assert not page.locator('main button[title^="打开"]').count()
    click('设置')
    switch.click()
    click('关闭')
    page.evaluate("""() => {
        window.installs=Object.fromEntries(window.catalogIds.slice(1,5).map((id,i)=>[id,i===1?'0.0.0':'0.1.0']))
        window.dispatchEvent(new Event('focus'))
    }""")
    click('分类')
    actions = ['install','open','update']
    colors = set()
    for kind in actions:
        button = page.locator('article button[data-action="'+kind+'"]').first
        button.locator('svg').wait_for()
        colors.add(button.evaluate('el=>getComputedStyle(el).backgroundColor'))
    assert len(colors)==3
    for width in [800,1180,1536]:
        page.set_viewport_size({'width':width,'height':800})
        assert page.locator('.grid .app-action').evaluate_all('bs=>bs.every(b=>b.getBoundingClientRect().right<=b.parentElement.getBoundingClientRect().right+1)')
        page.locator('.grid').screenshot(path=shots/f'actions-{width}.png')
    page.locator('article:has([data-action="update"]) .lead').first.click()
    page.locator('.detail [data-action="update"]').wait_for()
    page.locator('.detail [data-action="open"]').wait_for()
    assert not errors, errors
    browser.close()
    print('Orbit UI smoke test passed')
