use acadrust::{DwgWriter, DxfReader};
use std::cell::RefCell;
use std::io::Cursor;

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn allocate_dxf(length: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|buffer| {
        buffer.resize(length, 0);
        buffer.as_mut_ptr()
    })
}

fn convert(data: Vec<u8>) -> acadrust::Result<Vec<u8>> {
    let reader = DxfReader::from_reader(Cursor::new(data))?;
    let drawing = reader.read()?;
    DwgWriter::write_to_vec(&drawing)
}

#[unsafe(no_mangle)]
pub extern "C" fn write_dwg() -> bool {
    let result = convert(INPUT.with_borrow_mut(std::mem::take));
    let (ok, bytes) = match result {
        Ok(bytes) => (true, bytes),
        Err(error) => (false, error.to_string().into_bytes()),
    };
    OUTPUT.with_borrow_mut(|output| *output = bytes);
    ok
}

#[unsafe(no_mangle)]
pub extern "C" fn output_start() -> *const u8 {
    OUTPUT.with_borrow(|output| output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn output_length() -> usize {
    OUTPUT.with_borrow(Vec::len)
}

#[unsafe(no_mangle)]
pub extern "C" fn clear_output() {
    OUTPUT.with_borrow_mut(|output| *output = Vec::new());
}
