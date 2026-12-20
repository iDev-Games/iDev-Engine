use naga::back::PipelineConstants;
use naga::valid::{Capabilities, ValidationFlags, Validator};

// usage: nagachk file.wgsl entry [NAME=VALUE ...]
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let src = std::fs::read_to_string(&args[1]).unwrap();
    let entry = args[2].clone();
    let mut consts: PipelineConstants = Default::default();
    let stage = match args[3].as_str() { "vertex" => naga::ShaderStage::Vertex, "fragment" => naga::ShaderStage::Fragment, _ => naga::ShaderStage::Compute }; for a in &args[4..] { let (k, v) = a.split_once('=').unwrap(); consts.insert(k.to_string(), v.parse().unwrap()); }
    let module = match naga::front::wgsl::parse_str(&src) { Ok(m) => m, Err(e) => { println!("PARSE ERROR: {}", e.emit_to_string(&src)); std::process::exit(2); } };
    let mut v = Validator::new(ValidationFlags::all(), Capabilities::all());
    let info = match v.validate(&module) { Ok(i) => i, Err(e) => { println!("VALIDATE ERROR: {:?}", e); std::process::exit(3); } };
    let (m2, i2) = match naga::back::pipeline_constants::process_overrides(&module, &info, Some((stage, &entry)), &consts) {
        Ok(r) => (r.0.into_owned(), r.1.into_owned()),
        Err(e) => { println!("OVERRIDE ERROR: {:?}", e); std::process::exit(4); }
    };
    let mut out = String::new();
    let opts = naga::back::hlsl::Options::default();
    let po = naga::back::hlsl::PipelineOptions::default(); let mut w = naga::back::hlsl::Writer::new(&mut out, &opts, &po);
    match w.write(&m2, &i2, None) { Ok(_) => println!("OK hlsl {} bytes", out.len()), Err(e) => { println!("HLSL ERROR: {:?}", e); std::process::exit(5); } }
}
