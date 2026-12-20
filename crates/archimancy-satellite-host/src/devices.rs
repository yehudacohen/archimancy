//! `host-devices`: byte links to devices the install binds by name.
//!
//! This is the host side of `@archimancy/devices`' `DeviceTransport`: a guest
//! opens a named device (the binding name, such as `receipt`), writes, may
//! read answers, and closes. A shell implements it over USB, serial or TCP.

use std::future::Future;
use std::pin::Pin;

pub type DeviceFuture<T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send>>;

pub trait DeviceBackend: Send + Sync {
    /// Opens the device bound under `device` and returns a handle.
    fn open(&self, device: String) -> DeviceFuture<u64>;
    /// Writes `data` and returns how many bytes the device side accepted.
    fn write(&self, handle: u64, data: Vec<u8>) -> DeviceFuture<u64>;
    /// Reads up to `max_bytes`, or `None` when nothing arrives within `timeout_ms`.
    fn read(&self, handle: u64, max_bytes: u32, timeout_ms: u32) -> DeviceFuture<Option<Vec<u8>>>;
    fn close(&self, handle: u64) -> DeviceFuture<()>;
}

/// The default: no devices are bound, so every open fails.
#[derive(Debug, Default)]
pub struct NoDevices;

impl DeviceBackend for NoDevices {
    fn open(&self, device: String) -> DeviceFuture<u64> {
        Box::pin(async move { Err(format!("DEVICE_UNBOUND: no device is bound as {device}")) })
    }

    fn write(&self, handle: u64, _data: Vec<u8>) -> DeviceFuture<u64> {
        Box::pin(async move { Err(format!("DEVICE_CLOSED: no open device {handle}")) })
    }

    fn read(
        &self,
        handle: u64,
        _max_bytes: u32,
        _timeout_ms: u32,
    ) -> DeviceFuture<Option<Vec<u8>>> {
        Box::pin(async move { Err(format!("DEVICE_CLOSED: no open device {handle}")) })
    }

    fn close(&self, handle: u64) -> DeviceFuture<()> {
        Box::pin(async move { Err(format!("DEVICE_CLOSED: no open device {handle}")) })
    }
}
