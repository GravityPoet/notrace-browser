//! Resolve the OS route for each fixed GeoIP URL. Never set system-wide proxy
//! settings or fall back to a direct request when proxy policy is unknown.
use crate::{invalid_data, Result};
use core_foundation::{
    array::{CFArray, CFArrayRef},
    base::{CFType, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
    number::CFNumber,
    string::{CFString, CFStringRef},
    url::{CFURLCreateWithString, CFURLRef, CFURL},
};
use std::ptr;
use url::Url;

#[link(name = "CFNetwork", kind = "framework")]
unsafe extern "C" {
    fn CFNetworkCopySystemProxySettings() -> CFDictionaryRef;
    fn CFNetworkCopyProxiesForURL(url: CFURLRef, settings: CFDictionaryRef) -> CFArrayRef;
    static kCFProxyTypeKey: CFStringRef;
    static kCFProxyHostNameKey: CFStringRef;
    static kCFProxyPortNumberKey: CFStringRef;
    static kCFProxyTypeNone: CFStringRef;
    static kCFProxyTypeHTTP: CFStringRef;
    static kCFProxyTypeHTTPS: CFStringRef;
    static kCFProxyTypeSOCKS: CFStringRef;
    static kCFProxyTypeAutoConfigurationURL: CFStringRef;
    static kCFProxyTypeAutoConfigurationJavaScript: CFStringRef;
}

pub(super) fn proxy_for(url: &str) -> Result<Option<Url>> {
    let raw = unsafe { CFNetworkCopySystemProxySettings() };
    if raw.is_null() {
        return Err(invalid_data("无法读取系统代理设置，未直连查询"));
    }
    let settings = unsafe { CFDictionary::<CFString, CFType>::wrap_under_create_rule(raw) };
    route_for_settings(url, &settings)
}

fn route_for_settings(url: &str, settings: &CFDictionary<CFString, CFType>) -> Result<Option<Url>> {
    // Both Create/Copy APIs return owned CF objects. The array is specified
    // to contain proxy dictionaries; its first entry is the preferred route.
    let unknown = || invalid_data("无法核对系统代理路由，未直连查询");
    unsafe {
        let text = CFString::new(url);
        let raw = CFURLCreateWithString(ptr::null(), text.as_concrete_TypeRef(), ptr::null());
        if raw.is_null() {
            return Err(unknown());
        }
        let url = CFURL::wrap_under_create_rule(raw);
        let raw =
            CFNetworkCopyProxiesForURL(url.as_concrete_TypeRef(), settings.as_concrete_TypeRef());
        if raw.is_null() {
            return Err(unknown());
        }
        let routes = CFArray::<CFDictionary<CFString, CFType>>::wrap_under_create_rule(raw);
        let route = routes.get(0).ok_or_else(unknown)?;
        let kind = route
            .find(kCFProxyTypeKey)
            .and_then(|v| v.downcast::<CFString>())
            .ok_or_else(unknown)?;
        if kind == CFString::wrap_under_get_rule(kCFProxyTypeNone) {
            return Ok(None);
        }
        if kind == CFString::wrap_under_get_rule(kCFProxyTypeAutoConfigurationURL)
            || kind == CFString::wrap_under_get_rule(kCFProxyTypeAutoConfigurationJavaScript)
        {
            return Err(invalid_data("系统使用 PAC/WPAD 等自动代理，未直连查询"));
        }
        let scheme = if kind == CFString::wrap_under_get_rule(kCFProxyTypeSOCKS) {
            "socks5h"
        } else if kind == CFString::wrap_under_get_rule(kCFProxyTypeHTTP)
            || kind == CFString::wrap_under_get_rule(kCFProxyTypeHTTPS)
        {
            // CFNetwork's HTTPS setting denotes the destination protocol. A
            // native URLSession sends HTTP CONNECT to the configured proxy.
            "http"
        } else {
            return Err(invalid_data("系统使用自动代理等未解析路由，未直连查询"));
        };
        let host = route
            .find(kCFProxyHostNameKey)
            .and_then(|v| v.downcast::<CFString>())
            .ok_or_else(unknown)?
            .to_string();
        let port = route
            .find(kCFProxyPortNumberKey)
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|n| n.to_i32())
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| *n != 0)
            .ok_or_else(unknown)?;
        let mut endpoint = Url::parse(&format!("{scheme}://localhost"))?;
        if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
            endpoint.set_ip_host(ip.into()).map_err(|_| unknown())?;
        } else {
            endpoint.set_host(Some(&host)).map_err(|_| unknown())?;
        }
        endpoint.set_port(Some(port)).map_err(|_| unknown())?;
        Ok(Some(endpoint))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geo_system_routes_respect_tunnel_socks_exclusions_and_pac() {
        let key = CFString::new;
        let on = CFNumber::from(1).as_CFType();
        let port = CFNumber::from(24567).as_CFType();
        let host = key("127.0.0.1").as_CFType();
        let url = "https://geo.example.test/check";
        let bypass = CFArray::from_CFTypes(&[key("bypass.example.test")]).as_CFType();
        let https = CFDictionary::from_CFType_pairs(&[
            (key("HTTPSEnable"), on.clone()),
            (key("HTTPSProxy"), host.clone()),
            (key("HTTPSPort"), port.clone()),
            (key("ExceptionsList"), bypass),
        ]);
        assert_eq!(
            route_for_settings(url, &https).unwrap().unwrap().as_str(),
            "http://127.0.0.1:24567/"
        );
        assert!(route_for_settings("https://bypass.example.test/", &https)
            .unwrap()
            .is_none());
        let socks = CFDictionary::from_CFType_pairs(&[
            (key("SOCKSEnable"), on.clone()),
            (key("SOCKSProxy"), host),
            (key("SOCKSPort"), port),
        ]);
        let sock = route_for_settings(url, &socks).unwrap().unwrap();
        assert_eq!(sock.scheme(), "socks5h");
        assert_eq!(sock.port(), Some(24567));
        let pac = CFDictionary::from_CFType_pairs(&[
            (key("ProxyAutoConfigEnable"), on),
            (
                key("ProxyAutoConfigURLString"),
                key("https://proxy.example.test/fixture.pac").as_CFType(),
            ),
        ]);
        assert!(route_for_settings(url, &pac).is_err());
    }
}
